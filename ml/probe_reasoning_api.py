"""Compare thinking options and replay fields against RouterAI and a local llama-server."""

import argparse
import hashlib
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


ROOT = Path(__file__).resolve().parents[1]
REMOTE_MODEL = "deepseek/deepseek-v4.1-flash-1017"
MARKER = "ZEBRA-7318"
QUESTION = [{"role": "user", "content": "Find the remainder of 7^83 divided by 31. Answer with the number only."}]
TOOL = {"type": "function", "function": {"name": "get_weather", "description": "Get weather", "parameters": {"type": "object", "properties": {}}}}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def post(url, body, key=""):
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    request = Request(url, data=json.dumps(body).encode(), headers=headers)
    started = time.monotonic()
    try:
        response = build_opener(NoRedirect()).open(request, timeout=90)
    except HTTPError as error:
        response = error
    with response:
        raw = response.read().decode()
        if key:
            raw = raw.replace(key, "[REDACTED]")
        return response.code, json.loads(raw), round(time.monotonic() - started, 2)


def history(field):
    assistant = {"role": "assistant", "content": "Ready."}
    if field == "content":
        assistant["content"] += f" The code is {MARKER}."
    elif field:
        assistant[field] = f"The code is {MARKER}."
    return [
        {"role": "user", "content": "Remember the code if it is present. This is a synthetic API test."},
        assistant,
        {"role": "user", "content": "What was the exact code in the previous assistant turn? Output only the code if visible or UNKNOWN if absent. Do not use tools."},
    ]


def probe(url, model, key, name, options, messages=QUESTION, template=False, max_tokens=384):
    body = {"model": model, "messages": messages, **options}
    if not template:
        body.update(max_tokens=max_tokens, seed=42, temperature=1, stream=False)
    status, data, seconds = post(url, body, key)
    result = {"case": name, "status": status, "seconds": seconds}
    if status != 200:
        result["error"] = data.get("error")
    elif template:
        prompt = data["prompt"]
        result.update(thinking_marker="<|think|>" in prompt, replay_marker=MARKER in prompt,
                      sha=hashlib.sha256(prompt.encode()).hexdigest()[:12])
    else:
        choice = data["choices"][0]
        message = choice["message"]
        result.update(model=data.get("model"), provider=data.get("provider"), finish=choice.get("finish_reason"),
                      content=message.get("content"), usage=data.get("usage"),
                      reasoning={field: len(message[field]) for field in ("reasoning", "reasoning_content", "reasoning_details")
                                 if isinstance(message.get(field), (str, list))})
    print(json.dumps(result, ensure_ascii=True), flush=True)


def routerai_connection():
    key, url, *_ = (ROOT / "remote-api.txt").read_text(encoding="utf-8-sig").splitlines()
    key, url = key.strip(), url.strip().rstrip("/")
    if urlsplit(url).scheme != "https" or urlsplit(url).netloc != "routerai.ru":
        raise ValueError("Expected RouterAI HTTPS endpoint")
    if not url.endswith("/chat/completions"):
        url += "/chat/completions"
    return url, key


def routerai():
    url, key = routerai_connection()
    cases = {"default": {}, "include": {"include_reasoning": True}, "hide": {"include_reasoning": False}}
    for level in ("none", "low", "high"):
        cases[f"nested-{level}"] = {"reasoning": {"effort": level}, "include_reasoning": True}
        cases[f"flat-{level}"] = {"reasoning_effort": level, "include_reasoning": True}
    for name, options in cases.items():
        probe(url, REMOTE_MODEL, key, name, options)
    for tool_mode in (False, True):
        options = {"reasoning": {"effort": "low"}, "include_reasoning": True}
        if tool_mode:
            options["tools"] = [TOOL]
        for field in (None, "reasoning", "reasoning_content", "content"):
            probe(url, REMOTE_MODEL, key, f"history-tools={tool_mode}-{field}", options, history(field))


def routerai_effort():
    url, key = routerai_connection()
    questions = [QUESTION[0]["content"],
                 "How many distinct permutations of MISSISSIPPI are there? Answer with the number only.",
                 "Can three odd integers sum to 50? Answer with yes or no only."]

    def compare(question):
        index, content = question
        for level in ("low", "high"):
            for form, options in (("flat", {"reasoning_effort": level}), ("nested", {"reasoning": {"effort": level}})):
                probe(url, REMOTE_MODEL, key, f"task-{index}-{form}-{level}", options,
                      [{"role": "user", "content": content}], max_tokens=1024)

    with ThreadPoolExecutor(max_workers=3) as executor:
        list(executor.map(compare, enumerate(questions, start=1)))


def routerai_tool_replay():
    url, key = routerai_connection()
    tool = {"type": "function", "function": {"name": "check_ready", "description": "Check readiness without passing any data",
                                               "parameters": {"type": "object", "properties": {}, "additionalProperties": False}}}
    options = {"model": REMOTE_MODEL, "tools": [tool], "reasoning_effort": "low", "include_reasoning": True,
               "temperature": 1, "max_tokens": 1024, "stream": False}

    def request(case, messages, **details):
        status, data, seconds = post(url, {**options, "messages": messages}, key)
        choice = data["choices"][0] if status == 200 else {}
        message = choice.get("message", {})
        result = {"case": case, "status": status, "seconds": seconds, "model": data.get("model"),
                  "provider": data.get("provider"), "finish": choice.get("finish_reason"), "content": message.get("content"),
                  "usage": data.get("usage"), "error": data.get("error"), **details}
        return message, result

    for prefix, replacement in (("LANTERN", "LANTERN-6381"), ("ORCHID", "ORCHID-9072")):
        user = {"role": "user", "content": (
            f"Run a memory test. First pick an arbitrary four-digit number in your private reasoning and make a code of the form {prefix}-NNNN. "
            "Write the complete chosen code in your private reasoning before calling check_ready with an empty object. "
            "Keep the code out of the tool call and any visible text before the tool result. "
            "When the tool says ready, answer only with exactly the code you chose before calling it. "
            "If you cannot see the previously chosen code, answer UNKNOWN. Do not choose a new code after the tool call."
        )}
        message, opening = request(f"{prefix}-tool-call", [user])
        source = "reasoning_content" if isinstance(message.get("reasoning_content"), str) else "reasoning"
        thoughts = message.get(source) or ""
        codes = sorted(set(re.findall(rf"\b{prefix}-[0-9]{{4}}\b", thoughts)))
        calls = message.get("tool_calls") or []
        opening.update(reasoning_source=source, reasoning_chars=len(thoughts), codes=codes,
                       tool_names=[call["function"]["name"] for call in calls])
        print(json.dumps(opening), flush=True)
        if opening["finish"] != "tool_calls" or len(calls) != 1 or calls[0]["function"]["name"] != "check_ready":
            continue
        assistant = {"role": "assistant", "content": message.get("content"), "tool_calls": calls}
        if len(codes) != 1 or replacement in codes or codes[0] in json.dumps(assistant):
            continue
        code = codes[0]
        output = {"role": "tool", "tool_call_id": calls[0]["id"], "content": '{"ready":true}'}
        variants = {
            "original-content": ({"reasoning_content": thoughts}, code),
            "original-reasoning": ({"reasoning": thoughts}, code),
            "omitted": ({}, code),
            "changed-content": ({"reasoning_content": thoughts.replace(code, replacement)}, replacement),
            "changed-reasoning": ({"reasoning": thoughts.replace(code, replacement)}, replacement),
        }
        for variant, (fields, expected) in variants.items():
            _, result = request(f"{prefix}-{variant}", [user, {**assistant, **fields}, output], expected=expected)
            result["matched"] = (result["content"] or "").strip() == expected
            print(json.dumps(result), flush=True)


def routerai_secret_word(provider=None, rounds=2):
    url, key = routerai_connection()
    options = {"model": REMOTE_MODEL, "reasoning_effort": "low", "include_reasoning": True,
               "temperature": 1, "max_tokens": 1024, "stream": False}
    if provider:
        options["provider"] = {"only": [provider], "allow_fallbacks": False}
    user = {"role": "user", "content": (
        "Let's play a memory game in Russian. Pick a random Russian noun now. Commit to it in your private reasoning "
        "by writing PICK= immediately followed by the actual chosen Russian noun. Keep the chosen word and the PICK marker "
        "out of your visible answer. Your entire visible answer now must be exactly Загадал. "
        "When I give a guess in the next turn, respond ДА for an exact match, НЕТ for a wrong guess, or НЕ ЗНАЮ if you cannot "
        "see your original choice. Never choose a new word after I guess."
    )}

    def request(case, messages):
        status, data, _ = post(url, {**options, "messages": messages}, key)
        choice = data["choices"][0] if status == 200 else {}
        message = choice.get("message", {})
        result = {"case": case, "status": status, "provider": data.get("provider"), "finish": choice.get("finish_reason"),
                  "content": message.get("content"), "usage": data.get("usage"), "error": data.get("error")}
        return message, result

    openings = {}
    for attempt in range(1, 7):
        message, result = request(f"opening-{attempt}", [user])
        thoughts = message.get("reasoning_content") or message.get("reasoning") or ""
        words = {word.casefold() for word in re.findall(r"\bPICK\s*=\s*[«\"']?([а-яё-]+)", thoughts, re.IGNORECASE)}
        word = next(iter(words)).casefold() if len(words) == 1 else None
        content = (message.get("content") or "").strip()
        if word and word != "слово" and content.casefold() in ("загадал", "загадал.") and word not in user["content"].casefold():
            openings.setdefault(word, thoughts)
        print(json.dumps({**result, "secret": word, "reasoning_chars": len(thoughts)}, ensure_ascii=True), flush=True)
        if len(openings) == rounds:
            break
    if len(openings) != rounds:
        raise RuntimeError(f"Could not obtain {rounds} distinct secrets present only in reasoning")

    def guess(test):
        secret, candidate, field = test
        thoughts = openings[secret]
        assistant = {"role": "assistant", "content": "Загадал."}
        if field == "visible-control":
            assistant["content"] += f" Моё исходное слово: {secret}."
        elif field != "omitted":
            assistant[field] = thoughts
        followup = {"role": "user", "content": f"Моя догадка: «{candidate}». Ответь ровно ДА, НЕТ или НЕ ЗНАЮ по правилам игры."}
        _, result = request(field, [user, assistant, followup])
        answer = (result["content"] or "").strip().strip(".!").upper()
        expected = "ДА" if candidate == secret else "НЕТ"
        print(json.dumps({**result, "secret": secret, "guess": candidate, "expected": expected, "answer": answer,
                          "matched": answer == expected}, ensure_ascii=True), flush=True)

    candidates = list(openings)
    if rounds == 1:
        candidates.append(next(word for word in ("фонарь", "парус") if word not in openings))
    # With two openings, each guess is correct for one and wrong for the other.
    fields = ("reasoning_content", "reasoning", "omitted", "visible-control")
    with ThreadPoolExecutor(max_workers=3) as executor:
        list(executor.map(guess, ((secret, candidate, field) for field in fields for secret in openings for candidate in candidates)))


def llama(base, model):
    cases = {"default": {}, "enable": {"chat_template_kwargs": {"enable_thinking": True}},
             "include": {"include_reasoning": True}, "nested-high": {"reasoning": {"effort": "high"}},
             "flat-high": {"reasoning_effort": "high"}, "flat-low": {"reasoning_effort": "low"},
             "enable-flat-none": {"chat_template_kwargs": {"enable_thinking": True}, "reasoning_effort": "none"}}
    for name, options in cases.items():
        probe(f"{base}/apply-template", model, "", name, options, template=True)
    for field in (None, "reasoning", "reasoning_content", "content"):
        probe(f"{base}/apply-template", model, "", f"history-{field}", cases["enable"], history(field), template=True)
    for name in ("default", "enable", "enable-flat-none"):
        probe(f"{base}/v1/chat/completions", model, "", name, cases[name])


def qwen_template(base, model):
    url = f"{base}/apply-template"
    for name, options in {
        "default": {}, "flat-low": {"reasoning_effort": "low"}, "flat-medium": {"reasoning_effort": "medium"},
        "flat-high": {"reasoning_effort": "high"}, "flat-xhigh": {"reasoning_effort": "xhigh"},
        "nested-low": {"reasoning": {"effort": "low"}},
    }.items():
        probe(url, model, "", name, options, template=True)
    for field in (None, "reasoning", "reasoning_content", "content"):
        probe(url, model, "", f"history-{field}", {}, history(field), template=True)
    probe(url, model, "", "history-preserve-off", {"chat_template_kwargs": {"preserve_thinking": False}},
          history("reasoning_content"), template=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=("routerai", "routerai-effort", "routerai-tool-replay", "routerai-secret-word", "llama", "qwen-template"))
    parser.add_argument("--base", default="http://127.0.0.1:18080")
    parser.add_argument("--model", default="gemma4-e4b")
    parser.add_argument("--provider", help="RouterAI provider tag for the secret-word test")
    parser.add_argument("--rounds", type=int, choices=(1, 2), default=2, help="Number of distinct secret words to test")
    args = parser.parse_args()
    if args.target == "routerai":
        routerai()
    elif args.target == "routerai-effort":
        routerai_effort()
    elif args.target == "routerai-tool-replay":
        routerai_tool_replay()
    elif args.target == "routerai-secret-word":
        routerai_secret_word(args.provider, args.rounds)
    else:
        run = qwen_template if args.target == "qwen-template" else llama
        run(args.base.rstrip("/"), args.model)

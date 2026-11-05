"""Compare thinking options and replay fields against RouterAI and a local llama-server."""

import argparse
import hashlib
import json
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
    parser.add_argument("target", choices=("routerai", "routerai-effort", "llama", "qwen-template"))
    parser.add_argument("--base", default="http://127.0.0.1:18080")
    parser.add_argument("--model", default="gemma4-e4b")
    args = parser.parse_args()
    if args.target == "routerai":
        routerai()
    elif args.target == "routerai-effort":
        routerai_effort()
    else:
        run = qwen_template if args.target == "qwen-template" else llama
        run(args.base.rstrip("/"), args.model)

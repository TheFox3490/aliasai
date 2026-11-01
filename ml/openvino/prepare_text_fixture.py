"""Synthetic Russian text only; freeze one rendered no-thinking prompt for both engines."""
import argparse
import hashlib
import json
from pathlib import Path
import time

from experiment_common import ROOT, MODEL
from transformers import AutoTokenizer


def generated_cases(tokenizer):
    instruction = "Напиши подробное практическое руководство по разработке локального голосового приложения. Объясни решения и приведи примеры. Исходные заметки:\n"
    paragraph = ("Приложение сохраняет исходную запись в WAV, отдельно хранит эталон и результат распознавания. "
                 "Пользователь выбирает микрофон, удерживает кнопку записи и проверяет сделанный дубль. "
                 "Нужно сравнивать качество речи в комнате и на фоне музыки, измерять задержку и расход памяти. "
                 "История изменений помогает повторять эксперименты и возвращаться к прежним настройкам.\n")
    suffix = "\nДай развёрнутый ответ на русском языке с последовательными шагами и пояснениями."
    body = tokenizer.encode(paragraph * 30, add_special_tokens=False)
    cases = []
    for target, label in [(256, "short"), (1024, "long")]:
        best = None
        # Find an actual text (rather than splicing token IDs) close to the target length.
        lo, hi = 0, min(len(body), target + 32)
        while lo <= hi:
            middle = (lo + hi) // 2
            content = instruction + tokenizer.decode(body[:middle], skip_special_tokens=False) + suffix
            prompt = tokenizer.apply_chat_template([{"role": "user", "content": content}], tokenize=False,
                                                   add_generation_prompt=True, enable_thinking=False)
            ids = tokenizer.encode(prompt, add_special_tokens=False)
            if best is None or abs(len(ids) - target) < abs(len(best["tokenIds"]) - target):
                best = {"label": label, "targetInputTokens": target, "prompt": prompt, "tokenIds": ids}
            if len(ids) < target:
                lo = middle + 1
            elif len(ids) > target:
                hi = middle - 1
            else:
                break
        assert best["prompt"].startswith(tokenizer.bos_token)
        assert best["tokenIds"].count(tokenizer.bos_token_id) == 1 and "<|think|>" not in best["prompt"]
        # This pinned tokenizer has an identity post-processor; keep the rendered BOS.
        # The native runtime must independently reproduce these exact IDs before timing.
        best["genaiPrompt"] = best["prompt"]
        assert tokenizer.encode(best["genaiPrompt"], add_special_tokens=True) == best["tokenIds"]
        best["inputTokens"] = len(best["tokenIds"])
        best["promptSha256"] = hashlib.sha256(best["prompt"].encode()).hexdigest()
        cases.append(best)
    return cases


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--frozen", type=Path, help="Reuse cases from a committed benchmark JSON")
    args = parser.parse_args()
    tokenizer = AutoTokenizer.from_pretrained(MODEL, local_files_only=True, trust_remote_code=False)
    cases = json.loads(args.frozen.read_text("utf-8"))["cases"] if args.frozen else generated_cases(tokenizer)
    for case in cases:
        if (tokenizer.encode(case["prompt"], add_special_tokens=False) != case["tokenIds"]
                or tokenizer.encode(case["genaiPrompt"], add_special_tokens=True) != case["tokenIds"]
                or len(case["tokenIds"]) != case["inputTokens"]
                or case["tokenIds"].count(tokenizer.bos_token_id) != 1
                or "<|think|>" in case["prompt"]
                or hashlib.sha256(case["prompt"].encode()).hexdigest() != case["promptSha256"]):
            raise ValueError("Frozen prompt/tokenizer identity check failed")
    directory = ROOT / f"artifacts/gemma-text-bench-{time.time_ns()}"
    directory.mkdir(parents=True)
    fixture = {"directory": str(directory), "scope": "synthetic text only; no user recordings or ASR",
               "enableThinking": False, "cases": cases}
    file = directory / "fixture.json"
    file.write_text(json.dumps(fixture, ensure_ascii=False, indent=2) + "\n", "utf-8")
    (ROOT / "artifacts/gemma-text-fixture-path.txt").write_text(str(file), "utf-8")
    print(json.dumps({"file": str(file), "inputTokens": [case["inputTokens"] for case in cases]}), flush=True)


if __name__ == "__main__":
    main()

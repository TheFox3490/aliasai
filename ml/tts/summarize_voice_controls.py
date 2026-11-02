"""Freeze all six preselected seed controls; no selection or pitch correction."""
from pathlib import Path
import json
import sys
import hashlib
from summarize_voice_parity import rough_pitch, sha, ROOT, FOLDER

sys.stdout.reconfigure(encoding="utf-8")


def main():
    target = ROOT / "docs/research/2026-11-02-qwen-tts-voice-controls.json"
    if target.exists():
        raise FileExistsError(target)
    report = {"seeds": list(range(42, 48)), "rows": [], "rule": "All consecutive preselected seeds, same literal text, no regenerated or selected winners; RNG algorithms differ."}
    texts = set()
    for seed in report["seeds"]:
        row = {"seed": seed}
        for label, stem in (("python", "python-control"), ("native", "native-corrected")):
            name = stem + str(seed)
            metadata = json.loads((FOLDER / (name + ".json")).read_text(encoding="utf-8"))
            wav = FOLDER / (name + ".wav")
            assert metadata.get("eos") and sha(wav) == metadata["wavSha256"], name
            assert sha(FOLDER / (name + ".codes.i32le")) == metadata["codecSha256"], name
            text = metadata.get("text") or metadata["command"][metadata["command"].index("-p") + 1]
            texts.add(text)
            row[label] = {"path": str(wav.relative_to(ROOT)), "wavSha256": sha(wav), "codecSha256": metadata["codecSha256"], **rough_pitch(wav), "metadata": metadata}
        report["rows"].append(row)
    assert len(texts) == 1
    report["text"] = texts.pop()
    report["textUtf8Sha256"] = hashlib.sha256(report["text"].encode("utf-8")).hexdigest()
    report["summary"] = {label: {
        "roughF0MediansHz": [row[label]["roughF0MedianHz"] for row in report["rows"]],
        "rangeHz": [min(row[label]["roughF0MedianHz"] for row in report["rows"]), max(row[label]["roughF0MedianHz"] for row in report["rows"])],
    } for label in ("python", "native")}
    report["limitations"] = "Six seeds are descriptive controls, not a statistical speaker-identity benchmark. F0 can have octave/voicing errors and does not establish timbre. No developer human listening. No claim of equal RNG or bit-identical stochastic output."
    with target.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    rows = "\n".join(f"<tr><th>{seed}</th><td><audio controls preload='none' src='python-control{seed}.wav'></audio></td><td><audio controls preload='none' src='native-corrected{seed}.wav'></audio></td></tr>" for seed in report["seeds"])
    html = """<!doctype html><html lang='ru'><meta charset='utf-8'><title>Aiden — шесть контрольных пар</title><style>body{font:16px/1.5 system-ui;max-width:1100px;margin:40px auto;padding:0 24px;background:#f2f7f6;color:#183c40}table{width:100%;background:white;border-collapse:collapse}td,th{padding:12px;border-bottom:1px solid #dbe7e4}audio{width:100%;min-width:260px}</style><h1>Aiden: шесть контрольных пар</h1><p>Один точный текст: «Это компас? Он помогает определить стороны света.» Завершающих CRLF нет. Каждый seed — отдельный дубль; одинаковые номера не означают одинаковый RNG. Все подряд seed42–47 сохранены без отбора и изменения pitch.</p><table><tr><th>Seed</th><th>Официальный Python FP32</th><th>Исправленный llama.cpp</th></tr>""" + rows + """</table><p>Это проверка характера голоса, не скорости. Тембр оцените прослушиванием: F0 и ASR не являются проверкой идентичности диктора.</p><p><a href='index.html'>Контроли одинаковых codec IDs и CRLF</a></p></html>"""
    with (FOLDER / "controls.html").open("x", encoding="utf-8") as stream:
        stream.write(html)
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

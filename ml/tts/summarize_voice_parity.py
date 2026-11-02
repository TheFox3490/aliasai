"""Export the completed codec/sampler/conditioning study; never synthesize audio."""
from pathlib import Path
import hashlib
import json
import sys
import wave
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / "audio-examples/qwen3-tts-voice-parity"
sys.stdout.reconfigure(encoding="utf-8")


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def rough_pitch(path):
    with wave.open(str(path), "rb") as stream:
        assert (stream.getnchannels(), stream.getsampwidth(), stream.getframerate()) == (1, 2, 24000)
        audio = np.frombuffer(stream.readframes(stream.getnframes()), dtype="<i2").astype(float) / 32768
    values = []
    size, hop, rate = 1440, 240, 24000
    for start in range(0, len(audio) - size, hop):
        frame = audio[start:start + size]
        frame = frame - frame.mean()
        if np.sqrt(np.mean(frame ** 2)) < 0.015:
            continue
        spectrum = np.fft.rfft(frame * np.hanning(size), n=4096)
        ac = np.fft.irfft(spectrum * spectrum.conj(), n=4096)[:size]
        ac /= ac[0] + 1e-15
        lo, hi = int(rate / 400), int(rate / 60)
        peaks = np.flatnonzero((ac[lo:hi] > ac[lo - 1:hi - 1]) & (ac[lo:hi] > ac[lo + 1:hi + 1])) + lo
        if len(peaks):
            peaks = peaks[ac[peaks] >= max(0.5, max(ac[peaks]) * 0.9)]
            if len(peaks):
                values.append(rate / float(peaks[0]))
    return {"durationSeconds": len(audio) / rate, "roughF0MedianHz": float(np.median(values)) if values else None,
        "roughF0QuartilesHz": np.percentile(values, [25, 75]).tolist() if values else [], "voicedFrames": len(values)}


def wave_metrics(a, b):
    a, b = a.astype(float), b.astype(float)
    assert a.shape == b.shape
    return {"samples": len(a), "correlation": float(np.corrcoef(a, b)[0, 1]),
        "relativeL2": float(np.linalg.norm(a - b) / np.linalg.norm(a)), "maxAbsError": float(np.max(np.abs(a - b)))}


def main():
    target = ROOT / "docs/research/2026-11-02-qwen-tts-voice-parity.json"
    if target.exists():
        raise FileExistsError(target)
    names = ["python-trace42", "native-from-python42", "native-trace42", "python-from-native42",
        "native-gelufix-from-python42", "native-tempfix42",
        "python-control42", "python-control43", "python-control44",
        "native-corrected42", "native-corrected43", "native-corrected44",
        "python-crlf42", "python-nocrlf1024-42"]
    report = {"date": "2026-11-02", "audio": {}, "crossDecode": {}, "sourceMetadata": {}}
    for name in names:
        metadata = json.loads((FOLDER / (name + ".json")).read_text(encoding="utf-8"))
        path = FOLDER / (name + ".wav")
        assert sha(path) == metadata["wavSha256"], name
        if metadata["mode"] == "generate":
            assert metadata.get("eos"), name
            assert sha(FOLDER / (name + ".codes.i32le")) == metadata["codecSha256"], name
        report["audio"][name] = {"path": str(path.relative_to(ROOT)), "sha256": sha(path), **rough_pitch(path)}
        report["sourceMetadata"][name] = metadata
    py = np.fromfile(FOLDER / "python-trace42.audio.f32le", dtype="<f4")
    native = np.fromfile(FOLDER / "native-from-python42.audio.f32le", dtype="<f4")
    fixed = np.fromfile(FOLDER / "native-gelufix-from-python42.audio.f32le", dtype="<f4")
    report["crossDecode"]["pythonCodesOriginalNativeDecoder"] = wave_metrics(py, native)
    report["crossDecode"]["pythonCodesCorrectedNativeDecoder"] = wave_metrics(py, fixed)
    with wave.open(str(FOLDER / "native-trace42.wav"), "rb") as stream:
        original = np.frombuffer(stream.readframes(stream.getnframes()), dtype="<i2").astype(float) / 32768
    reference = np.fromfile(FOLDER / "python-from-native42.audio.f32le", dtype="<f4")
    report["crossDecode"]["nativeCodesPythonDecoderVsOriginalPCM16"] = wave_metrics(reference, original)
    for name in ["prefill-parity", "fp32-cache-control", "temperature-isolation", "conditioning-correction"]:
        report[name] = json.loads((FOLDER / (name + ".json")).read_text(encoding="utf-8"))
    report["textBoundaryControl"] = {
        "sourceTxtSha256": sha(ROOT / "audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/03-aiden.txt"),
        "sourceTxtDecoded": (ROOT / "audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/03-aiden.txt").read_bytes().decode("utf-8"),
        "oldPython42Sha256": sha(ROOT / "audio-examples/qwen3-tts-voice-check/01-python-short-aiden.wav"),
        "crlfReproducesOldPython42": report["audio"]["python-crlf42"]["sha256"] == sha(ROOT / "audio-examples/qwen3-tts-voice-check/01-python-short-aiden.wav"),
        "sameNoCrlfAcross512And1024": report["audio"]["python-control42"]["sha256"] == report["audio"]["python-nocrlf1024-42"]["sha256"],
    }
    cli_path = FOLDER / "python-cli-normalized42.wav"
    report["cliTextNormalization"] = {
        "metadata": json.loads(Path(str(cli_path) + ".json").read_text(encoding="utf-8")),
        "wavSha256": sha(cli_path),
        "matchesExactNoCrlfControl": sha(cli_path) == report["audio"]["python-nocrlf1024-42"]["sha256"],
    }
    report["samePrefillAcrossSeeds"] = {
        "python": all((FOLDER / ("python-control42.inputs_embeds.f32le")).read_bytes() == (FOLDER / (f"python-control{s}.inputs_embeds.f32le")).read_bytes() for s in (43, 44)),
        "native": all((FOLDER / "native-corrected42.prefill-logits.f32le").read_bytes() == (FOLDER / (f"native-corrected{s}.prefill-logits.f32le")).read_bytes() for s in (43, 44)),
    }
    report["builds"] = {name: json.loads((ROOT / f".runtime/{name}/build-result.json").read_text(encoding="utf-8-sig")) for name in ("llama-qwen-tts-parity-cpu", "llama-qwen-tts-corrected-cpu")}
    report["asrCheck"] = json.loads((FOLDER / "corrected-asr-check.json").read_text(encoding="utf-8"))
    report["limitations"] = ["Three controlled seeds are not a statistical speaker-identity benchmark.",
        "F0 uses rough autocorrelation; octave/voicing errors possible. It is not timbre or speaker identity.",
        "Torch and native RNG streams differ; equal seed numbers do not mean equal samples.",
        "No human listening by the development agent; audio is provided for the user.",
        "No speed benchmark, Vulkan, application integration, pitch shifting or seed selection.",
        "Teacher-forced comparison covers initial backbone prefill, not every predictor/frame."]
    with target.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    rows = "\n".join(f"<tr><th>{seed}</th><td><audio controls preload='none' src='python-control{seed}.wav'></audio></td><td><audio controls preload='none' src='native-corrected{seed}.wav'></audio></td></tr>" for seed in (42, 43, 44))
    html = """<!doctype html><html lang='ru'><meta charset='utf-8'><title>Aiden — проверка голоса</title>
<style>body{font:16px/1.5 system-ui;max-width:1100px;margin:40px auto;padding:0 24px;background:#f2f7f6;color:#183c40}table{border-collapse:collapse;width:100%;background:white}th,td{padding:14px;border-bottom:1px solid #dbe7e4}audio{width:100%;min-width:260px}details{margin:24px 0}p{max-width:900px}</style>
<h1>Aiden: Python и исправленный llama.cpp</h1><p>Точный текст во всех трёх парах: «Это компас? Он помогает определить стороны света.» Без завершающего перевода строки. Озвучка не менялась постобработкой.</p>
<p>Каждый seed — отдельный дубль. Одинаковый номер не означает одинаковую последовательность случайных чисел в двух движках. Сравнивайте также диапазон вариантов внутри одного столбца.</p>
<table><tr><th>Seed</th><th>Официальный Python FP32</th><th>llama.cpp: исправленный sampler и точные embeddings</th></tr>""" + rows + """</table>
<details><summary>Контроль декодера: одни и те же коды</summary><p>Слева исходный Python; справа те же codec IDs, декодированные native. Различие waveform менее 0,1% L2.</p><audio controls preload='none' src='python-trace42.wav'></audio><audio controls preload='none' src='native-from-python42.wav'></audio></details>
<details><summary>Контроль CRLF в исходном TXT</summary><p>Один текст и seed42, но первый файл содержит завершающий CRLF. Это реальное различие входа модели, влияющее на просодию.</p><audio controls preload='none' src='python-crlf42.wav'></audio><audio controls preload='none' src='python-nocrlf1024-42.wav'></audio></details>
<p>Выбор Aiden и codec EOS подтверждены. Разборчивость дополнительно проверена ASR; естественность и тембр оцените прослушиванием. Это исследование корректности, не тест скорости.</p></html>"""
    with (FOLDER / "index.html").open("x", encoding="utf-8") as stream:
        stream.write(html)
    print(json.dumps({"report": str(target), "pitch": {key: val["roughF0MedianHz"] for key, val in report["audio"].items()}, "textBoundaryControl": report["textBoundaryControl"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

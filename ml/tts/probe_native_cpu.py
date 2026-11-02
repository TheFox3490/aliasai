"""One bounded, offline CustomVoice smoke test; no application integration."""
import argparse
import array
import ctypes
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import time
import wave

sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parents[2]
TEXT = "Это компас? Он помогает определить стороны света."


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


class Counters(ctypes.Structure):
    _fields_ = [("cb", ctypes.c_ulong), ("faults", ctypes.c_ulong)] + [
        (name, ctypes.c_size_t) for name in (
            "peak_working_set", "working_set", "peak_paged_pool", "paged_pool",
            "peak_nonpaged_pool", "nonpaged_pool", "pagefile", "peak_pagefile",
        )
    ]


def normalized(text):
    return re.findall(r"\w+", text.casefold().replace("ё", "е"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--id", default="01-aiden")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,60}", args.id):
        parser.error("Invalid output ID")
    folder = ROOT / "audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu"
    folder.mkdir(parents=True, exist_ok=True)
    wav = folder / (args.id + ".wav")
    log = folder / (args.id + ".log")
    output = folder / (args.id + ".json")
    text = folder / (args.id + ".txt")
    for path in (wav, log, output, text):
        if path.exists():
            raise FileExistsError(path)
    build = ROOT / ".runtime/llama-qwen-tts-customvoice-cpu"
    binary = build / "bin/llama-tts.exe"
    build_metadata = json.loads((build / "build-result.json").read_text(encoding="utf-8-sig"))
    assert digest(binary) == build_metadata["binarySha256"], "Native executable changed"
    previous = json.loads((ROOT / "docs/research/2026-11-02-qwen-tts-gguf.json").read_text(encoding="utf-8"))
    for artifact in previous["artifacts"]:
        path = ROOT / artifact["path"]
        assert path.stat().st_size == artifact["bytes"] and digest(path) == artifact["sha256"], "GGUF changed"
    model = ROOT / ".models/qwen3-tts-0.6b-customvoice-llamacpp"
    command = [str(binary), "-m", str(model / "talker-Q8_0.gguf"),
        "--mmproj", str(model / "mmproj-customvoice-F16.gguf"),
        "-p", TEXT, "--tts-lang", "ru", "--tts-voice", "aiden",
        "-c", "2048", "-b", "512", "-ub", "512", "-n", "512",
        "-t", "8", "-tb", "8", "-ngl", "0", "--no-mmproj-offload",
        "--temp", "0.9", "--top-k", "50", "--top-p", "1", "--min-p", "0",
        "--repeat-penalty", "1.05", "--repeat-last-n", "2048", "--seed", "42",
        "-fit", "off", "--verbose", "--output", str(wav)]
    text.write_text(TEXT + "\n", encoding="utf-8")
    started = time.perf_counter()
    peak = 0
    timed_out = False
    with log.open("xb") as stream:
        process = subprocess.Popen(command, cwd=ROOT, stdout=stream, stderr=subprocess.STDOUT)
        while True:
            counters = Counters()
            counters.cb = ctypes.sizeof(counters)
            if ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(int(process._handle)), ctypes.byref(counters), counters.cb):
                peak = max(peak, counters.peak_working_set)
            try:
                process.wait(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                if time.perf_counter() - started > 600:
                    process.kill()
                    process.wait()
                    timed_out = True
                    break
    elapsed = time.perf_counter() - started
    logs = log.read_text(encoding="utf-8", errors="replace")
    report = {"text": TEXT, "command": command, "exitCode": process.returncode,
        "timedOut": timed_out, "wallSeconds": elapsed, "peakWorkingSetBytes": peak,
        "build": build_metadata, "logSha256": digest(log),
        "speakerConditioningConfirmed": "built-in Qwen voice 'aiden', token 154797" in logs,
        "modelStopConfirmed": "speech termination: model stop" in logs and "Qwen codec EOS reached: token 154086" in logs,
        "samplerCaveat": "Native code-predictor temperature is fixed at 1.0; official Python default is 0.9. Seeds/RNG are not equivalent."}
    valid = process.returncode == 0 and report["speakerConditioningConfirmed"] and report["modelStopConfirmed"] and wav.exists()
    if valid:
        with wave.open(str(wav), "rb") as audio:
            assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()) == (1, 2, 24000, "NONE")
            samples = array.array("h", audio.readframes(audio.getnframes()))
            duration = audio.getnframes() / audio.getframerate()
        rms = math.sqrt(sum(value * value for value in samples) / len(samples)) / 32768
        assert 0.5 < duration < 40 and rms > 0.0001, "Empty/invalid waveform"
        report["wav"] = {"path": str(wav.relative_to(ROOT)), "sha256": digest(wav),
            "bytes": wav.stat().st_size, "durationSeconds": duration, "sampleRate": 24000,
            "rms": rms, "peak": max(abs(value) for value in samples) / 32768,
            "wallRealTimeFactor": elapsed / duration}
        if duration <= 20:
            request = {"requestId": "native-tts-check", "audioPath": str(wav), "sha256": digest(wav), "threads": 8}
            asr = subprocess.run([str(ROOT / ".venv/Scripts/python.exe"), str(ROOT / "ml/asr_worker.py"),
                "--model-dir", str(ROOT / ".models/faster-whisper-small"), "--lock-file", str(ROOT / "ml/model-lock.json")],
                input=json.dumps(request) + "\n", text=True, encoding="utf-8", capture_output=True, timeout=180, cwd=ROOT)
            messages = [json.loads(line) for line in asr.stdout.splitlines() if line.strip()]
            final = next((message for message in messages if message.get("type") == "result"), None)
            report["asrCheck"] = {"exitCode": asr.returncode, "result": final,
                "errors": [m for m in messages if m.get("type") in ("error", "fatal")],
                "normalizedExactMatch": final is not None and normalized(final["text"]) == normalized(TEXT)}
    report["nativeSmokePassed"] = valid
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: report.get(key) for key in ("exitCode", "wallSeconds", "peakWorkingSetBytes", "nativeSmokePassed", "wav", "asrCheck")}, ensure_ascii=False, indent=2))
    if not valid:
        print("\n".join(logs.splitlines()[-25:]))
    return 0 if valid else 1


if __name__ == "__main__":
    raise SystemExit(main())

"""Measure cold/warm CPU inference without editing source recordings or their catalog."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import wave

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--recordings-dir", type=Path, required=True)
    parser.add_argument("--threads", type=int, nargs="+", default=[4, 8], choices=[4, 8])
    parser.add_argument("--repeats", type=int, default=2)
    args = parser.parse_args()
    results = []
    for threads in args.threads:
        boot = time.perf_counter()
        worker = subprocess.Popen([sys.executable, "-u", str(ROOT / "ml/asr_worker.py"),
            "--model-dir", str(ROOT / ".models/faster-whisper-small"),
            "--lock-file", str(ROOT / "ml/model-lock.json")], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            text=True, encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1"})
        try:
            ready = json.loads(worker.stdout.readline())
            if ready["type"] != "ready":
                raise RuntimeError(ready)
            startup_ms = (time.perf_counter() - boot) * 1000
            for cycle in range(args.repeats):
                for wav in sorted(args.recordings_dir.glob("*.wav")):
                    with wave.open(str(wav), "rb") as source:
                        duration = source.getnframes() / source.getframerate()
                    start = time.perf_counter()
                    worker.stdin.write(json.dumps({"requestId": "bench", "audioPath": str(wav.resolve()),
                        "sha256": hashlib.sha256(wav.read_bytes()).hexdigest(), "threads": threads}) + "\n")
                    worker.stdin.flush()
                    while True:
                        line = worker.stdout.readline()
                        if not line:
                            raise RuntimeError("ASR worker stopped unexpectedly")
                        result = json.loads(line)
                        if result["type"] != "phase":
                            break
                    if result["type"] != "result":
                        raise RuntimeError(result)
                    row = {**result, "file": wav.name, "durationSeconds": duration, "threads": threads, "cycle": cycle,
                           "startupMs": startup_ms if not results or (cycle == 0 and wav == sorted(args.recordings_dir.glob('*.wav'))[0]) else 0,
                           "requestMs": (time.perf_counter() - start) * 1000,
                           "rtf": result["inferenceMs"] / (duration * 1000)}
                    results.append(row)
                    print(json.dumps({key: row[key] for key in ("file", "durationSeconds", "threads", "cycle", "coldModel", "modelLoadMs", "inferenceMs", "rtf", "text")}, ensure_ascii=False), flush=True)
        finally:
            worker.stdin.close()
            worker.wait(timeout=10)
    output = ROOT / "artifacts" / ("asr-benchmark-" + datetime.datetime.now(datetime.UTC).strftime("%Y%m%dT%H%M%SZ") + ".json")
    output.parent.mkdir(exist_ok=True)
    output.write_text(json.dumps(results, ensure_ascii=False, indent=2), "utf-8")
    print("Benchmark results: " + str(output), flush=True)


if __name__ == "__main__":
    main()

"""Local JSONL worker. Input contains only audio identity and fixed decoding options."""
import time
BOOT = time.perf_counter()
import argparse
import dataclasses
import gc
import hashlib
import io
import json
import os
import platform
import sys
import wave
from importlib.metadata import version
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"
sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
sys.stdin.reconfigure(encoding="utf-8")
from faster_whisper import WhisperModel

OPTIONS = dict(language="ru", task="transcribe", beam_size=1, best_of=1, temperature=0.0,
               condition_on_previous_text=False, vad_filter=False, initial_prompt=None,
               prefix=None, hotwords=None, word_timestamps=False)


def emit(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)


def verify_model(model_dir, manifest):
    if manifest["repository"] != "Systran/faster-whisper-small":
        raise ValueError("Unexpected model repository")
    if not {"config.json", "model.bin", "tokenizer.json"}.issubset(manifest["files"]):
        raise ValueError("Incomplete model manifest")
    for filename, expected in manifest["files"].items():
        path = model_dir / filename
        if Path(filename).name != filename or path.is_symlink() or not path.is_file():
            raise ValueError("Missing or invalid model file: " + filename)
        with path.open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual != expected["sha256"] or path.stat().st_size != expected["bytes"]:
            raise ValueError("Model checksum mismatch: " + filename)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--lock-file", type=Path, required=True)
    args = parser.parse_args()
    manifest = json.loads(args.lock_file.read_text("utf-8"))
    verify_model(args.model_dir, manifest)
    environment = {"python": platform.python_version(), "platform": platform.platform(),
                   "packages": {name: version(name) for name in ("faster-whisper", "ctranslate2", "av", "numpy", "tokenizers")},
                   "modelRepository": manifest["repository"], "modelRevision": manifest["revision"],
                   "modelFiles": manifest["files"], "audioPreprocessing": "PyAV decode/resample to 16000 Hz mono; source WAV unchanged"}
    emit({"type": "ready", "startupMs": (time.perf_counter() - BOOT) * 1000, "environment": environment})
    model = None
    current_threads = None
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            threads = request["threads"]
            if threads not in (4, 8):
                raise ValueError("Unsupported CPU thread count")
            audio_path = Path(request["audioPath"])
            if audio_path.is_symlink() or audio_path.stat().st_size > 44 + 192000 * 20 * 2:
                raise ValueError("Invalid input audio")
            audio = audio_path.read_bytes()
            if hashlib.sha256(audio).hexdigest() != request["sha256"]:
                raise ValueError("Source WAV checksum mismatch")
            with wave.open(io.BytesIO(audio), "rb") as wav:
                if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getcomptype() != "NONE" or wav.getnframes() > wav.getframerate() * 20:
                    raise ValueError("Expected mono PCM16 WAV, at most 20 seconds")
            load_ms = 0
            cold_model = model is None or current_threads != threads
            if cold_model:
                emit({"type": "phase", "requestId": request["requestId"], "phase": "loading"})
                model = None
                gc.collect()
                start = time.perf_counter()
                model = WhisperModel(str(args.model_dir), device="cpu", compute_type="int8",
                                     cpu_threads=threads, num_workers=1, local_files_only=True)
                current_threads = threads
                load_ms = (time.perf_counter() - start) * 1000
            emit({"type": "phase", "requestId": request["requestId"], "phase": "recognizing"})
            start = time.perf_counter()
            segments, info = model.transcribe(io.BytesIO(audio), **OPTIONS)
            segments = list(segments)  # Inference is lazy; consume before stopping the timer.
            elapsed_ms = (time.perf_counter() - start) * 1000
            emit({"type": "result", "requestId": request["requestId"],
                  "text": "".join(segment.text for segment in segments).strip(),
                  "modelLoadMs": load_ms, "inferenceMs": elapsed_ms, "coldModel": cold_model,
                  "environment": {**environment, "effectiveComputeType": getattr(model.model, "compute_type", "unknown"),
                                  "effectiveDecoding": dataclasses.asdict(info.transcription_options)},
                  "segments": [{"start": s.start, "end": s.end, "text": s.text,
                                "avgLogprob": s.avg_logprob, "noSpeechProbability": s.no_speech_prob} for s in segments]})
        except Exception as error:
            emit({"type": "error", "requestId": request.get("requestId") if isinstance(request, dict) else None,
                  "error": f"{type(error).__name__}: {error}"})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit({"type": "fatal", "error": f"{type(error).__name__}: {error}"})
        sys.exit(1)

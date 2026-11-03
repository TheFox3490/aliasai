"""Resident, offline Qwen3-TTS CPU worker. JSONL stdin/stdout; WAV in an owned directory."""
import argparse
import contextlib
import hashlib
import json
import os
import platform
import re
import sys
import time
from importlib.metadata import version
from pathlib import Path

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false", CUDA_VISIBLE_DEVICES="")
sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
sys.stdin.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker_common import memory_mb

REPOSITORY = "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"
VOICES = ["aiden", "ryan", "serena", "vivian", "uncle_fu", "dylan", "eric", "ono_anna", "sohee"]

def emit(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True, type=Path)
    parser.add_argument("--lock-file", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--repository", choices=(REPOSITORY, "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"), default=REPOSITORY)
    args = parser.parse_args()
    manifest = json.loads(args.lock_file.read_text("utf-8"))
    if manifest["repository"] != args.repository:
        raise ValueError("Unexpected model repository")
    for name, expected in manifest["files"].items():
        relative = Path(name)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError("Invalid model path")
        file = args.model_dir / relative
        if file.is_symlink() or not file.is_file() or not file.resolve().is_relative_to(args.model_dir.resolve()):
            raise ValueError("Missing model file")
        with file.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != expected["sha256"] or file.stat().st_size != expected["bytes"]:
            raise ValueError("Model checksum mismatch: " + name)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    if args.output_dir.is_symlink():
        raise ValueError("Invalid output directory")
    with contextlib.redirect_stdout(sys.stderr):
        import torch
        import numpy as np
        import soundfile as sf
        from qwen_tts import Qwen3TTSModel
    torch.set_num_interop_threads(1)
    environment = {"python": platform.python_version(), "platform": platform.platform(), "repository": args.repository,
        "revision": manifest["revision"], "device": "cpu", "dtype": "float32", "attention": "sdpa",
        "runtimeLockSha256": hashlib.sha256((Path(__file__).parent / "uv.lock").read_bytes()).hexdigest(),
        "modelLockSha256": hashlib.sha256(args.lock_file.read_bytes()).hexdigest(),
        "packages": {p: version(p) for p in ["qwen-tts", "torch", "torchaudio", "transformers", "numpy", "soundfile"]}}
    emit({"type": "ready", "protocolVersion": 1, "voices": VOICES, "languages": ["Russian"], "streaming": False})
    model = None
    generation_check = {}
    for line in sys.stdin:
        request = None
        try:
            if len(line) > 16000:
                raise ValueError("Request too large")
            request = json.loads(line)
            request_id = request.get("requestId")
            if not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}", request_id):
                raise ValueError("Invalid request ID")
            text = request.get("text")
            if not isinstance(text, str) or not text.strip() or len(text) > 2000:
                raise ValueError("Expected text, at most 2000 characters")
            if request.get("voice") not in VOICES or request.get("language") != "Russian":
                raise ValueError("Unsupported voice/language")
            if type(request.get("threads")) is not int or request["threads"] not in (4, 8):
                raise ValueError("Unsupported CPU threads")
            if type(request.get("seed")) is not int or not 0 <= request["seed"] <= 2147483647:
                raise ValueError("Invalid seed")
            output = args.output_dir / (request_id + ".wav")
            if output.exists():
                raise ValueError("Output already exists; use a new request ID")
            torch.set_num_threads(request["threads"])
            torch.manual_seed(request["seed"])
            cold = model is None
            load_ms = 0
            if cold:
                emit({"type": "phase", "requestId": request_id, "phase": "loading"})
                start = time.perf_counter()
                with contextlib.redirect_stdout(sys.stderr):
                    model = Qwen3TTSModel.from_pretrained(str(args.model_dir), device_map="cpu", dtype=torch.float32,
                        attn_implementation="sdpa", local_files_only=True)
                model.model.eval()
                if model.model.device.type != "cpu" or model.model.dtype != torch.float32:
                    raise ValueError("Expected CPU FP32")
                original_generate = model.model.talker.generate
                def tracked_generate(*a, **kw):
                    result = original_generate(*a, **kw)
                    generation_check["generatedTokens"] = int(result.sequences.shape[-1])
                    generation_check["finishReason"] = "eos" if int(result.sequences[0, -1]) == model.model.config.talker_config.codec_eos_token_id else "length"
                    if generation_check["finishReason"] != "eos":
                        raise ValueError("Codec generation did not reach EOS; partial audio not accepted")
                    return result
                model.model.talker.generate = tracked_generate
                load_ms = (time.perf_counter() - start) * 1000
            emit({"type": "phase", "requestId": request_id, "phase": "synthesizing"})
            start = time.perf_counter()
            with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
                wavs, sample_rate = model.generate_custom_voice(text=text, language="Russian", speaker=request["voice"],
                    non_streaming_mode=True, max_new_tokens=1024)
            synthesis_ms = (time.perf_counter() - start) * 1000
            if len(wavs) != 1:
                raise ValueError("Expected one waveform")
            audio = np.asarray(wavs[0], dtype=np.float32)
            if audio.ndim != 1 or not len(audio) or not np.isfinite(audio).all() or np.max(np.abs(audio)) < 1e-6:
                raise ValueError("Empty or non-finite waveform")
            duration = len(audio) / sample_rate
            if not 0 < duration < 80:
                raise ValueError("Generation exceeded the accepted audio duration")
            emit({"type": "phase", "requestId": request_id, "phase": "saving"})
            start = time.perf_counter()
            # Exclusive file creation prevents accidental overwrite of earlier samples.
            with output.open("xb") as stream:
                sf.write(stream, audio, sample_rate, format="WAV", subtype="PCM_16")
            save_ms = (time.perf_counter() - start) * 1000
            emit({"type": "result", "requestId": request_id, "audioPath": str(output.resolve()),
                "sha256": hashlib.sha256(output.read_bytes()).hexdigest(), "sampleRate": sample_rate,
                "durationSeconds": duration, "coldModel": cold, "modelLoadMs": load_ms,
                "synthesisMs": synthesis_ms, "saveMs": save_ms, "realTimeFactor": synthesis_ms / 1000 / duration,
                "environment": {**environment, "voice": request["voice"], "language": "Russian", "threads": request["threads"],
                    "seed": request["seed"], "nonStreamingMode": True, "maxNewTokens": 1024,
                    "generationDefaults": model.generate_defaults, **generation_check, "memoryMiB": memory_mb()}})
        except Exception as error:
            emit({"type": "error", "requestId": request.get("requestId") if isinstance(request, dict) else None,
                  "error": f"{type(error).__name__}: {error}"})

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit({"type": "fatal", "error": f"{type(error).__name__}: {error}"})
        sys.exit(1)

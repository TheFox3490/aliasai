"""Offline official Qwen3-ASR-0.6B, Transformers CPU FP32, bounded JSONL requests."""
import time
BOOT = time.perf_counter()
import argparse
import contextlib
import hashlib
import io
import json
import os
import platform
import sys
from importlib.metadata import version
from pathlib import Path
from worker_common import verify_model, read_audio, memory_mb

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["CUDA_VISIBLE_DEVICES"] = ""
sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
sys.stdin.reconfigure(encoding="utf-8")


def emit(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--lock-file", type=Path, required=True)
    args = parser.parse_args()
    files = ["chat_template.json", "config.json", "generation_config.json", "merges.txt",
             "model.safetensors", "preprocessor_config.json", "tokenizer_config.json", "vocab.json"]
    manifest = verify_model(args.model_dir, args.lock_file, "Qwen/Qwen3-ASR-0.6B", files)
    root = Path(__file__).resolve().parents[1]
    runtime_hash = hashlib.sha256((root / "ml/qwen/uv.lock").read_text("utf-8").encode("utf-8")).hexdigest()
    # Imports/model loading can print progress. Keep stdout exclusively JSONL.
    with contextlib.redirect_stdout(sys.stderr):
        import torch
        import numpy as np
        import av
        from qwen_asr import Qwen3ASRModel
    if any(version(name) != expected for name, expected in (("qwen-asr", "0.0.6"), ("transformers", "4.57.6"), ("torch", "2.10.0+cpu"), ("av", "16.1.0"))):
        raise ValueError("Unexpected Qwen runtime; sync ml/qwen/uv.lock")
    torch.set_num_interop_threads(1)
    environment = {"python": platform.python_version(), "platform": platform.platform(),
        "packages": {name: version(name) for name in ("qwen-asr", "torch", "transformers", "av", "numpy", "accelerate")},
        "modelRepository": manifest["repository"], "modelRevision": manifest["revision"], "modelFiles": manifest["files"],
        "runtimeLockSha256": runtime_hash, "audioPreprocessing": "PyAV resample to 16000 Hz mono; official Qwen processor; source unchanged",
        "effectiveComputeType": "float32", "effectiveDecoding": {"language": "Russian", "context": "", "hotwords": None, "doSample": False,
            "numBeams": 1, "maxNewTokens": 256, "forcedAligner": None, "attention": "sdpa"}}
    emit({"type": "ready", "startupMs": (time.perf_counter() - BOOT) * 1000, "environment": environment})
    model = None
    current_threads = None
    generated_tokens = 0
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            audio = read_audio(request)
            threads = request["threads"]
            torch.set_num_threads(threads)
            cold = model is None
            load_ms = 0
            if cold:
                emit({"type": "phase", "requestId": request["requestId"], "phase": "loading"})
                start = time.perf_counter()
                with contextlib.redirect_stdout(sys.stderr):
                    model = Qwen3ASRModel.from_pretrained(str(args.model_dir), device_map="cpu", dtype=torch.float32,
                        attn_implementation="sdpa", local_files_only=True, max_inference_batch_size=1, max_new_tokens=256)
                model.model.eval()
                if model.model.dtype != torch.float32 or model.model.device.type != "cpu":
                    raise ValueError("Expected CPU FP32 Qwen model")
                generation = model.model.thinker.generation_config
                generation.do_sample = False
                generation.num_beams = 1
                generation.temperature = 1.0  # Unused with greedy decoding; avoid an irrelevant sampling warning.
                generation.pad_token_id = 151645
                generation.eos_token_id = [151645, 151643]
                original_generate = model.model.generate
                def tracked_generate(*a, **kw):
                    nonlocal generated_tokens
                    output = original_generate(*a, **kw)
                    tokens = output.sequences[0, kw["input_ids"].shape[1]:]
                    generated_tokens = int(tokens.numel())
                    eos = generation.eos_token_id
                    eos = eos if isinstance(eos, list) else [eos]
                    if generated_tokens >= 256 and int(tokens[-1]) not in eos:
                        raise ValueError("Qwen generation limit reached; partial transcription was not accepted")
                    return output
                model.model.generate = tracked_generate
                load_ms = (time.perf_counter() - start) * 1000
            current_threads = threads
            emit({"type": "phase", "requestId": request["requestId"], "phase": "recognizing"})
            start = time.perf_counter()
            with av.open(io.BytesIO(audio)) as container:
                resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
                frames = [f.to_ndarray().reshape(-1) for frame in container.decode(audio=0) for f in resampler.resample(frame)]
                frames += [f.to_ndarray().reshape(-1) for f in resampler.resample(None)]
            waveform = np.concatenate(frames).astype(np.float32)
            with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
                results = model.transcribe(audio=(waveform, 16000), context="", language="Russian", return_time_stamps=False)
            elapsed_ms = (time.perf_counter() - start) * 1000
            emit({"type": "result", "requestId": request["requestId"], "text": results[0].text,
                "modelLoadMs": load_ms, "inferenceMs": elapsed_ms, "coldModel": cold,
                "environment": {**environment, "effectiveDevice": str(model.model.device), "cpuThreads": current_threads,
                    "generatedTokens": generated_tokens, "processMemoryMiB": memory_mb()}, "segments": []})
        except Exception as error:
            emit({"type": "error", "requestId": request.get("requestId") if isinstance(request, dict) else None,
                "error": f"{type(error).__name__}: {error}"})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit({"type": "fatal", "error": f"{type(error).__name__}: {error}"})
        sys.exit(1)

"""Offline GigaAM v3 CTC INT8. JSONL protocol compatible with the Whisper worker."""
import time
BOOT = time.perf_counter()
import argparse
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
sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
sys.stdin.reconfigure(encoding="utf-8")
import onnx_asr
import onnxruntime as ort
from faster_whisper.audio import decode_audio


def emit(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)


def memory_mb():
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes
    class Counters(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
            (name, ctypes.c_size_t) for name in ("PeakWorkingSetSize", "WorkingSetSize",
            "QuotaPeakPagedPoolUsage", "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage",
            "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage")]
    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    get_process = ctypes.windll.kernel32.GetCurrentProcess
    get_process.restype = wintypes.HANDLE
    read = ctypes.windll.psapi.GetProcessMemoryInfo
    read.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    if not read(get_process(), ctypes.byref(counters), counters.cb):
        return None
    return {"workingSet": counters.WorkingSetSize / 1048576, "peakWorkingSet": counters.PeakWorkingSetSize / 1048576}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--lock-file", type=Path, required=True)
    args = parser.parse_args()
    manifest = json.loads(args.lock_file.read_text("utf-8"))
    required = {"config.json", "v3_ctc.int8.onnx", "v3_vocab.txt", "LICENSE.txt"}
    if manifest["repository"] != "istupakov/gigaam-v3-onnx" or set(manifest["files"]) != required:
        raise ValueError("Unexpected GigaAM manifest")
    for filename, expected in manifest["files"].items():
        path = args.model_dir / filename
        if path.is_symlink() or not path.is_file():
            raise ValueError("Missing or invalid model file: " + filename)
        with path.open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual != expected["sha256"] or path.stat().st_size != expected["bytes"]:
            raise ValueError("Model checksum mismatch: " + filename)
    if version("onnx-asr") != "0.12.0":
        raise ValueError("Expected onnx-asr 0.12.0; sync uv.lock")
    environment = {"python": platform.python_version(), "platform": platform.platform(),
        "packages": {name: version(name) for name in ("onnx-asr", "onnxruntime", "av", "numpy")},
        "modelRepository": manifest["repository"], "modelRevision": manifest["revision"], "modelFiles": manifest["files"],
        "audioPreprocessing": "PyAV decode/resample to 16000 Hz mono; onnx-asr gigaam_v3 NumPy features; source unchanged",
        "effectiveComputeType": "int8", "effectiveDecoding": {"decoder": "ctc-greedy", "vad": False, "hotwords": None}}
    emit({"type": "ready", "startupMs": (time.perf_counter() - BOOT) * 1000, "environment": environment})
    model = None
    current_threads = None
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            threads = request["threads"]
            if type(threads) is not int or threads not in (4, 8):
                raise ValueError("Unsupported CPU thread count")
            audio_path = Path(request["audioPath"])
            if audio_path.is_symlink() or audio_path.stat().st_size > 44 + 192000 * 20 * 2:
                raise ValueError("Invalid input audio")
            audio = audio_path.read_bytes()
            if hashlib.sha256(audio).hexdigest() != request["sha256"]:
                raise ValueError("Source WAV checksum mismatch")
            with wave.open(io.BytesIO(audio), "rb") as wav:
                if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getcomptype() != "NONE" or not 0 < wav.getnframes() <= wav.getframerate() * 20:
                    raise ValueError("Expected mono PCM16 WAV, at most 20 seconds")
            cold = model is None or current_threads != threads
            load_ms = 0
            if cold:
                emit({"type": "phase", "requestId": request["requestId"], "phase": "loading"})
                model = None
                gc.collect()
                start = time.perf_counter()
                options = ort.SessionOptions()
                options.intra_op_num_threads = threads
                options.inter_op_num_threads = 1
                options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                model = onnx_asr.load_model("gigaam-v3-ctc", args.model_dir, quantization="int8",
                    providers=["CPUExecutionProvider"], sess_options=options,
                    preprocessor_config={"use_numpy_preprocessors": True, "max_concurrent_workers": 1})
                current_threads = threads
                load_ms = (time.perf_counter() - start) * 1000
            emit({"type": "phase", "requestId": request["requestId"], "phase": "recognizing"})
            start = time.perf_counter()
            text = model.recognize(decode_audio(io.BytesIO(audio), sampling_rate=16000), sample_rate=16000)
            elapsed_ms = (time.perf_counter() - start) * 1000
            emit({"type": "result", "requestId": request["requestId"], "text": text,
                "modelLoadMs": load_ms, "inferenceMs": elapsed_ms, "coldModel": cold,
                "environment": {**environment, "providers": ["CPUExecutionProvider"], "cpuThreads": threads,
                    "processMemoryMiB": memory_mb()}, "segments": []})
        except Exception as error:
            emit({"type": "error", "requestId": request.get("requestId") if isinstance(request, dict) else None,
                "error": f"{type(error).__name__}: {error}"})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit({"type": "fatal", "error": f"{type(error).__name__}: {error}"})
        sys.exit(1)

"""Small standard-library helpers for the isolated Qwen sidecar."""
import hashlib
import io
import json
from pathlib import Path
import sys
import wave


def verify_model(directory, lock, repository, required):
    manifest = json.loads(Path(lock).read_text("utf-8"))
    if manifest["repository"] != repository or set(manifest["files"]) != set(required):
        raise ValueError("Unexpected model manifest")
    for name, expected in manifest["files"].items():
        path = Path(directory) / name
        if Path(name).name != name or path.is_symlink() or not path.is_file():
            raise ValueError("Missing or invalid model file: " + name)
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if path.stat().st_size != expected["bytes"] or digest != expected["sha256"]:
            raise ValueError("Model checksum mismatch: " + name)
    return manifest


def read_audio(request):
    if type(request["threads"]) is not int or request["threads"] not in (4, 8):
        raise ValueError("Unsupported CPU thread count")
    path = Path(request["audioPath"])
    if path.is_symlink() or path.stat().st_size > 44 + 192000 * 20 * 2:
        raise ValueError("Invalid input audio")
    audio = path.read_bytes()
    if hashlib.sha256(audio).hexdigest() != request["sha256"]:
        raise ValueError("Source WAV checksum mismatch")
    with wave.open(io.BytesIO(audio), "rb") as wav:
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getcomptype() != "NONE" or not 0 < wav.getnframes() <= wav.getframerate() * 20:
            raise ValueError("Expected mono PCM16 WAV, at most 20 seconds")
    return audio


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

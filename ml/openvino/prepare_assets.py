"""Prepare pinned IR and only the missing Google audio weights, never user recordings."""
import hashlib
import json
import os
from pathlib import Path
import struct
import sys
import urllib.request

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
from huggingface_hub import snapshot_download
from filelock import FileLock

ROOT = Path(__file__).resolve().parents[2]
LOCK = Path(__file__).with_name("model-lock.json")
MODEL = ROOT / ".models/gemma-4-e4b-openvino"
AUDIO = ROOT / ".models/gemma-4-e4b-audio-source"
AUDIO_REPOSITORY = "google/gemma-4-E4B-it"
AUDIO_REVISION = "ee0ef6023621cff504d758262d4e04895a5af4a2"


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_range(url, start, end, target=None):
    request = urllib.request.Request(url + f"?aliasai_range={start}_{end}", headers={"Range": f"bytes={start}-{end}"})
    with urllib.request.urlopen(request, timeout=60) as response:
        if response.status != 206 or not response.headers.get("Content-Range", "").startswith(f"bytes {start}-{end}/"):
            raise ValueError("Server did not return the requested byte range")
        if target is None:
            data = response.read(end - start + 2)
            if len(data) != end - start + 1:
                raise ValueError("Incorrect HTTP range size")
            return data
        received = 0
        while chunk := response.read(1024 * 1024):
            received += len(chunk)
            if received > end - start + 1:
                raise ValueError("HTTP range exceeds requested size")
            target.write(chunk)
        if received != end - start + 1:
            raise ValueError("Truncated audio tensor range")


def main():
    lock = json.loads(LOCK.read_text("utf-8"))
    snapshot_download(lock["repository"], revision=lock["revision"], local_dir=MODEL,
                      allow_patterns=list(lock["files"]), max_workers=3)
    for name, expected in lock["files"].items():
        if Path(name).name != name:
            raise ValueError("Invalid asset filename")
        file = MODEL / name
        if file.is_symlink() or not file.is_file() or file.stat().st_size != expected["bytes"]:
            raise ValueError("Wrong asset size/type: " + name)
        actual = digest(file)
        if expected.get("publishedSha256") and actual != expected["publishedSha256"]:
            raise ValueError("Published checksum mismatch: " + name)
        if expected.get("sha256") and actual != expected["sha256"]:
            raise ValueError("Locked checksum mismatch: " + name)
        if not expected.get("publishedSha256"):
            data = file.read_bytes()
            git_hash = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
            if git_hash != expected["gitBlobId"]:
                raise ValueError("Pinned Git blob mismatch: " + name)
        expected["sha256"] = actual
    LOCK.write_text(json.dumps(lock, indent=2) + "\n", "utf-8")
    print("OpenVINO IR verified", flush=True)
    prepare_audio()


def prepare_audio():
    AUDIO.mkdir(parents=True, exist_ok=True)
    with FileLock(str(AUDIO / ".prepare.lock")):
        prepare_audio_locked()


def prepare_audio_locked():
    audio_lock = Path(__file__).with_name("audio-source-lock.json")
    checkpoint = AUDIO / "audio.safetensors"
    if checkpoint.exists() and audio_lock.exists():
        if digest(checkpoint) != json.loads(audio_lock.read_text("utf-8"))["sha256"]:
            raise ValueError("Extracted audio checkpoint checksum mismatch")
        print("Audio source verified", flush=True)
        return
    snapshot_download(AUDIO_REPOSITORY, revision=AUDIO_REVISION, local_dir=AUDIO,
                      allow_patterns=["config.json", "processor_config.json", "preprocessor_config.json"])
    url = f"https://huggingface.co/{AUDIO_REPOSITORY}/resolve/{AUDIO_REVISION}/model.safetensors"
    header_size = struct.unpack("<Q", read_range(url, 0, 7))[0]
    if header_size > 5_000_000:
        raise ValueError("Invalid safetensors header size")
    header_bytes = read_range(url, 8, 7 + header_size)
    header = json.loads(header_bytes)
    selected = {k: v for k, v in header.items() if k.startswith(("model.audio_tower.", "model.embed_audio."))}
    if not selected:
        raise ValueError("No audio tensors in source checkpoint")
    end = 0
    for value in sorted(selected.values(), key=lambda t: t["data_offsets"][0]):
        if value["data_offsets"][0] != end:
            raise ValueError("Audio tensors are not contiguous; do not download unrelated weights")
        end = value["data_offsets"][1]
    encoded = json.dumps(selected, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 8)
    temporary = checkpoint.with_suffix(".part")
    with temporary.open("wb") as stream:
        stream.write(struct.pack("<Q", len(encoded)))
        stream.write(encoded)
        read_range(url, 8 + header_size, 7 + header_size + end, stream)
    temporary.replace(checkpoint)
    audio_lock.write_text(json.dumps({"repository": AUDIO_REPOSITORY, "revision": AUDIO_REVISION,
        "sourceFile": "model.safetensors", "originalHeaderSha256": hashlib.sha256(header_bytes).hexdigest(),
        "range": [8 + header_size, 7 + header_size + end], "tensorCount": len(selected),
        "tensorBytes": end, "bytes": checkpoint.stat().st_size, "sha256": digest(checkpoint)}, indent=2) + "\n", "utf-8")
    print(json.dumps({"audioTensors": len(selected), "downloadedTensorBytes": end, "verifiedRange": True}), flush=True)


if __name__ == "__main__":
    prepare_audio() if "--audio-only" in sys.argv else main()

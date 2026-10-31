"""One-time pinned download of the GigaAM v3 CTC INT8 ONNX conversion."""
import hashlib
import json
import os
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
from huggingface_hub import snapshot_download

ROOT = Path(__file__).resolve().parents[1]
REPO = "istupakov/gigaam-v3-onnx"
REVISION = "322c3b29492673eb7d0b434bfa9dfb8653e34d02"
FILES = ["config.json", "v3_ctc.int8.onnx", "v3_vocab.txt", "LICENSE.txt"]
MODEL_DIR = ROOT / ".models/gigaam-v3-ctc-int8"
LOCK = ROOT / "ml/gigaam-model-lock.json"


def main():
    previous = json.loads(LOCK.read_text("utf-8")) if LOCK.exists() else None
    revision = previous["revision"] if previous else REVISION
    print(f"Downloading {REPO}@{revision}", flush=True)
    snapshot_download(REPO, revision=revision, local_dir=MODEL_DIR, allow_patterns=FILES)
    files = {}
    for name in FILES:
        path = MODEL_DIR / name
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        files[name] = {"bytes": path.stat().st_size, "sha256": digest}
    manifest = {"repository": REPO, "revision": revision, "files": files}
    if previous and manifest != previous:
        raise RuntimeError("Model files differ from the committed lock")
    LOCK.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"revision": revision, "downloadBytes": sum(f["bytes"] for f in files.values())}), flush=True)


if __name__ == "__main__":
    main()

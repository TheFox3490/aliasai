"""Pinned official Qwen3-ASR download; inference never downloads model files."""
import hashlib
import json
import os
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
from huggingface_hub import snapshot_download

ROOT = Path(__file__).resolve().parents[1]
REPO = "Qwen/Qwen3-ASR-0.6B"
REVISION = "5eb144179a02acc5e5ba31e748d22b0cf3e303b0"
FILES = ["chat_template.json", "config.json", "generation_config.json", "merges.txt",
         "model.safetensors", "preprocessor_config.json", "tokenizer_config.json", "vocab.json"]
MODEL_DIR = ROOT / ".models/qwen3-asr-0.6b"
LOCK = ROOT / "ml/qwen-model-lock.json"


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

"""One-time, pinned download. The inference worker never downloads anything."""
import hashlib
import json
import os
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
from huggingface_hub import HfApi, snapshot_download

ROOT = Path(__file__).resolve().parents[1]
MODEL_DIR = ROOT / ".models" / "faster-whisper-small"
LOCK = ROOT / "ml" / "model-lock.json"
REPO = "Systran/faster-whisper-small"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    previous = json.loads(LOCK.read_text("utf-8")) if LOCK.exists() else None
    revision = previous["revision"] if previous else HfApi().model_info(REPO).sha
    print(f"Downloading {REPO}@{revision}", flush=True)
    snapshot_download(REPO, revision=revision, local_dir=MODEL_DIR,
                      allow_patterns=["config.json", "model.bin", "tokenizer.json", "vocabulary.*", "preprocessor_config.json"])
    files = {}
    for path in sorted(MODEL_DIR.iterdir()):
        if path.is_file() and path.name != ".gitattributes":
            files[path.name] = {"bytes": path.stat().st_size, "sha256": digest(path)}
    if not {"config.json", "model.bin", "tokenizer.json"}.issubset(files):
        raise RuntimeError("Missing required model files")
    if previous and files != previous["files"]:
        raise RuntimeError("Model files differ from the committed lock; download was not accepted")
    manifest = {"repository": REPO, "revision": revision, "files": files}
    LOCK.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"modelDirectory": str(MODEL_DIR), "revision": revision,
                      "downloadBytes": sum(item["bytes"] for item in files.values())}), flush=True)


if __name__ == "__main__":
    main()

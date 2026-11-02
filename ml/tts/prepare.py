"""Download one pinned official CustomVoice checkpoint, then record file hashes."""
import hashlib
import json
import os
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
from huggingface_hub import snapshot_download

ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"
REVISION = "85e237c12c027371202489a0ec509ded67b5e4b5"
DIRECTORY = ROOT / ".models/qwen3-tts-0.6b-customvoice"
LOCK = ROOT / "ml/tts/model-lock.json"
FILES = ["README.md", "config.json", "generation_config.json", "merges.txt", "model.safetensors",
         "preprocessor_config.json", "tokenizer_config.json", "vocab.json", "speech_tokenizer/config.json",
         "speech_tokenizer/configuration.json", "speech_tokenizer/model.safetensors", "speech_tokenizer/preprocessor_config.json"]

def main():
    previous = json.loads(LOCK.read_text("utf-8")) if LOCK.exists() else None
    if previous and (previous["repository"] != REPOSITORY or previous["revision"] != REVISION):
        raise ValueError("Unexpected pinned model")
    print(f"Downloading {REPOSITORY}@{REVISION}", flush=True)
    snapshot_download(REPOSITORY, revision=REVISION, local_dir=DIRECTORY, allow_patterns=FILES)
    files = {}
    for name in FILES:
        file = DIRECTORY / name
        with file.open("rb") as stream:
            files[name] = {"bytes": file.stat().st_size, "sha256": hashlib.file_digest(stream, "sha256").hexdigest()}
    manifest = {"repository": REPOSITORY, "revision": REVISION, "files": files}
    if previous and previous != manifest:
        raise ValueError("Model checksum differs from committed lock")
    LOCK.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"revision": REVISION, "bytes": sum(f["bytes"] for f in files.values())}), flush=True)

if __name__ == "__main__":
    main()

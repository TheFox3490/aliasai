"""Download one pinned official CustomVoice checkpoint, then record file hashes."""
import argparse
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model-size', choices=('0.6b', '1.7b'), default='0.6b')
    args = parser.parse_args()
    repository, revision, directory, lock = REPOSITORY, REVISION, DIRECTORY, LOCK
    if args.model_size == '1.7b':
        repository = 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice'
        revision = '0c0e3051f131929182e2c023b9537f8b1c68adfe'
        directory = ROOT / '.models/qwen3-tts-1.7b-customvoice'
        lock = ROOT / 'ml/tts/model-1.7b-lock.json'
    previous = json.loads(lock.read_text("utf-8")) if lock.exists() else None
    if previous and (previous["repository"] != repository or previous["revision"] != revision):
        raise ValueError("Unexpected pinned model")
    print(f"Downloading {repository}@{revision}", flush=True)
    snapshot_download(repository, revision=revision, local_dir=directory, allow_patterns=FILES, max_workers=2)
    files = {}
    for name in FILES:
        file = directory / name
        with file.open("rb") as stream:
            files[name] = {"bytes": file.stat().st_size, "sha256": hashlib.file_digest(stream, "sha256").hexdigest()}
    manifest = {"repository": repository, "revision": revision, "files": files}
    if previous and previous != manifest:
        raise ValueError("Model checksum differs from committed lock")
    lock.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"revision": revision, "bytes": sum(f["bytes"] for f in files.values())}), flush=True)

if __name__ == "__main__":
    main()

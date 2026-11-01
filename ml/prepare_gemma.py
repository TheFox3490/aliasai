"""Download the user's pinned Unsloth Gemma 4 E4B QAT quant + multimodal projector."""
import hashlib
import json
import os
from pathlib import Path
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
from huggingface_hub import snapshot_download

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / ".models/gemma-4-e4b-qat"
LOCK = ROOT / "ml/gemma-model-lock.json"
MANIFEST = {"repository": "unsloth/gemma-4-E4B-it-qat-GGUF", "revision": "8c5a9e4fd5482e2be20fe0bf013b4c262a8f4265", "files": {
    "gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf": {"bytes": 4215695776, "sha256": "df0fd4ee07072c607c29a0a1cb4f98918426cca12f45a2776bdd6ee6d09a4de3"},
    "mmproj-BF16.gguf": {"bytes": 991552320, "sha256": "7c9bafa27f82d658eda805c1d82ef62bb0368e1ff75f64f77de58ad318beaaf9"},
}}


def main():
    manifest = json.loads(LOCK.read_text("utf-8")) if LOCK.exists() else MANIFEST
    print(f"Downloading {manifest['repository']}@{manifest['revision']}", flush=True)
    snapshot_download(manifest["repository"], revision=manifest["revision"], local_dir=DIRECTORY,
                      allow_patterns=list(manifest["files"]))
    for name, expected in manifest["files"].items():
        path = DIRECTORY / name
        if Path(name).name != name or path.is_symlink():
            raise ValueError("Invalid model path")
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if path.stat().st_size != expected["bytes"] or digest != expected["sha256"]:
            raise ValueError("Model checksum mismatch: " + name)
    LOCK.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"downloadBytes": sum(f["bytes"] for f in manifest["files"].values()), "verified": True}), flush=True)


if __name__ == "__main__":
    main()

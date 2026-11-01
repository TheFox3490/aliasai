"""Prepare a separate pinned official Vulkan runtime; leave the app's CPU runtime intact."""
import hashlib
import json
from pathlib import Path
import stat
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / ".runtime/llama-b12032-vulkan"
LOCK = ROOT / "ml/llama-vulkan-runtime-lock.json"
ARCHIVE = {"url": "https://github.com/ggml-org/llama.cpp/releases/download/b12032/llama-b12032-bin-win-vulkan-x64.zip",
           "bytes": 37523450, "sha256": "19a8bbf269fa683ae7bc04f886c9c2a93e0655c2606f37d2b60069bf9e8bcc32"}


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    archive = DIRECTORY / "runtime.zip"
    if not archive.exists() or digest(archive) != ARCHIVE["sha256"]:
        temporary = archive.with_suffix(".part")
        print("Downloading official b12032 Windows x64 Vulkan archive", flush=True)
        with urllib.request.urlopen(ARCHIVE["url"], timeout=60) as source, temporary.open("wb") as target:
            while chunk := source.read(1024 * 1024):
                target.write(chunk)
        if temporary.stat().st_size != ARCHIVE["bytes"] or digest(temporary) != ARCHIVE["sha256"]:
            raise ValueError("Runtime archive size/SHA mismatch")
        temporary.replace(archive)
    if archive.stat().st_size != ARCHIVE["bytes"] or digest(archive) != ARCHIVE["sha256"]:
        raise ValueError("Runtime archive size/SHA mismatch")
    with zipfile.ZipFile(archive) as bundle:
        for entry in bundle.infolist():
            target = (DIRECTORY / entry.filename).resolve()
            if not target.is_relative_to(DIRECTORY.resolve()) or stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError("Invalid archive path")
        bundle.extractall(DIRECTORY)
    files = {str(p.relative_to(DIRECTORY)).replace("\\", "/"): {"bytes": p.stat().st_size, "sha256": digest(p)}
             for p in sorted(DIRECTORY.rglob("*")) if p.suffix.lower() in (".exe", ".dll")}
    if "llama-server.exe" not in files or "ggml-vulkan.dll" not in files:
        raise ValueError("Expected flat official server/Vulkan runtime")
    manifest = {"repository": "ggml-org/llama.cpp", "version": "b12032", "directory": ".runtime/llama-b12032-vulkan",
                "server": "llama-server.exe", "backend": "Vulkan", "archive": ARCHIVE, "files": files}
    if LOCK.exists() and json.loads(LOCK.read_text("utf-8")) != manifest:
        raise ValueError("Runtime files differ from committed lock")
    LOCK.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"verified": True, "files": len(files), "directory": str(DIRECTORY)}), flush=True)


if __name__ == "__main__":
    main()

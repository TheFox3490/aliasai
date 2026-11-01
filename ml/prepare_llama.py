"""Pinned official Windows x64 CPU runtime; verify GitHub's published archive digest."""
import hashlib
import json
from pathlib import Path
import stat
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / ".runtime/llama-b12032"
LOCK = ROOT / "ml/llama-runtime-lock.json"
ARCHIVE = {"url": "https://github.com/ggml-org/llama.cpp/releases/download/b12032/llama-b12032-bin-win-cpu-x64.zip",
           "bytes": 24582754, "sha256": "5296f5d18bb7d422c7c26f4bb9bc796d9d4f41e1312a8c296cff475bdc60d0d4"}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    archive = DIRECTORY / "runtime.zip"
    if not archive.exists() or digest(archive) != ARCHIVE["sha256"]:
        print("Downloading official llama.cpp b12032 CPU archive", flush=True)
        with urllib.request.urlopen(ARCHIVE["url"], timeout=60) as source, archive.open("wb") as target:
            while chunk := source.read(1024 * 1024):
                target.write(chunk)
    if archive.stat().st_size != ARCHIVE["bytes"] or digest(archive) != ARCHIVE["sha256"]:
        raise ValueError("Runtime archive checksum mismatch")
    with zipfile.ZipFile(archive) as z:
        for entry in z.infolist():
            target = (DIRECTORY / entry.filename).resolve()
            if not target.is_relative_to(DIRECTORY.resolve()) or stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError("Invalid archive path")
        z.extractall(DIRECTORY)
    files = {str(p.relative_to(DIRECTORY)).replace("\\", "/"): {"bytes": p.stat().st_size, "sha256": digest(p)}
             for p in sorted(DIRECTORY.rglob("*")) if p.suffix.lower() in (".exe", ".dll")}
    servers = [name for name in files if Path(name).name == "llama-server.exe"]
    if len(servers) != 1:
        raise ValueError("Expected one llama-server.exe")
    manifest = {"repository": "ggml-org/llama.cpp", "version": "b12032", "directory": ".runtime/llama-b12032",
                "server": servers[0], "archive": ARCHIVE, "files": files}
    if LOCK.exists() and json.loads(LOCK.read_text("utf-8")) != manifest:
        raise ValueError("Runtime files differ from committed lock")
    LOCK.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"verified": True, "files": len(files), "server": servers[0]}), flush=True)


if __name__ == "__main__":
    main()

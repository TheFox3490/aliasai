"""Install a checksum-pinned portable audio.cpp release; no system changes."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]
DIRECTORY = ROOT / '.runtime/audio-cpp-v0.9.3-vulkan'
ARCHIVE = ROOT / '.runtime/audio-v0.9.3-bin-windows-x64-vulkan.zip'
URL = 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.3/' + ARCHIVE.name
EXPECTED = 'd1741e16154f99ef96382a36d5e89ccf12fd4fda6ec7dcdcdbd122d82f525c11'
LOCK = ROOT / 'ml/omnivoice-tts/native-lock.json'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    if not ARCHIVE.exists():
        temporary = ARCHIVE.with_suffix('.zip.partial')
        subprocess.run(['curl.exe', '--fail', '--location', '--retry', '2', '--connect-timeout', '20',
                        '--max-time', '600', '--output', str(temporary), URL], check=True)
        if sha(temporary) != EXPECTED:
            raise ValueError('Release archive checksum differs')
        temporary.rename(ARCHIVE)
    if sha(ARCHIVE) != EXPECTED:
        raise ValueError('Release archive checksum differs')
    if not DIRECTORY.exists():
        DIRECTORY.mkdir()
        with zipfile.ZipFile(ARCHIVE) as archive:
            for member in archive.infolist():
                if not (DIRECTORY / member.filename).resolve().is_relative_to(DIRECTORY.resolve()):
                    raise ValueError('Unsafe archive path')
            archive.extractall(DIRECTORY)
    files = {p.relative_to(DIRECTORY).as_posix(): {'bytes': p.stat().st_size, 'sha256': sha(p)}
             for p in sorted(DIRECTORY.rglob('*')) if p.is_file()}
    manifest = {'repository': '0xShug0/audio.cpp', 'release': 'v0.9.3', 'archiveUrl': URL,
                'archiveSha256': EXPECTED, 'directory': DIRECTORY.relative_to(ROOT).as_posix(), 'files': files}
    if LOCK.exists() and json.loads(LOCK.read_text(encoding='utf-8')) != manifest:
        raise ValueError('Native runtime files changed')
    LOCK.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'files': len(files), 'directory': str(DIRECTORY),
                      'cli': [str(p) for p in DIRECTORY.rglob('audiocpp_cli.exe')]}, indent=2))


if __name__ == '__main__':
    main()

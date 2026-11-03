"""Install the publisher's portable CPU build alongside the existing Vulkan release."""
import hashlib
import json
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[2]
NAME = 'audio-v0.9.3-bin-windows-x64-cpu-portable.zip'
DIGEST = 'f5fa4662b7ec323dbe31d37e224e46159b064836a9005da384551a5248771eeb'
DIRECTORY = ROOT / '.runtime/audio-cpp-v0.9.3-cpu-portable'
LOCK = Path(__file__).parent / 'native-cpu-lock.json'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    archive = ROOT / '.runtime' / NAME
    url = 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.3/' + NAME
    if not archive.exists():
        partial = archive.with_suffix('.zip.partial')
        subprocess.run(['curl.exe', '--fail', '--location', '--retry', '2', '--connect-timeout', '20',
                        '--max-time', '600', '--continue-at', '-', '--output', str(partial), url], check=True)
        assert sha(partial) == DIGEST
        partial.replace(archive)
    assert sha(archive) == DIGEST
    if not DIRECTORY.exists():
        DIRECTORY.mkdir()
        with zipfile.ZipFile(archive) as zipped:
            for item in zipped.infolist():
                assert (DIRECTORY / item.filename).resolve().is_relative_to(DIRECTORY.resolve())
            zipped.extractall(DIRECTORY)
    data = {'repository': '0xShug0/audio.cpp', 'release': 'v0.9.3', 'directory': DIRECTORY.relative_to(ROOT).as_posix(),
            'flavor': 'cpu-portable', 'archiveUrl': url, 'archiveSha256': DIGEST,
            'files': {path.relative_to(DIRECTORY).as_posix(): {'bytes': path.stat().st_size, 'sha256': sha(path)}
                      for path in sorted(DIRECTORY.rglob('*')) if path.is_file()}}
    if LOCK.exists():
        assert json.loads(LOCK.read_text(encoding='utf-8')) == data
    LOCK.write_text(json.dumps(data, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'flavor': data['flavor'], 'files': len(data['files'])}), flush=True)


if __name__ == '__main__':
    main()

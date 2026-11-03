"""Pin the constructor's Chinese segmentation assets and keep future caches local."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / '.models/chatterbox-multilingual-v3'
REVISION = '5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18'
SHA = 'b216e7f92de7ae285aeab8feba2faa8ea8216e5995ff6fb3d391cc8356db1bfe'
URL = 'https://github.com/explosion/spacy-pkuseg/releases/download/v0.0.26/spacy_ontonotes.zip'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    cache = MODEL / 'aux/pkuseg'
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / 'spacy_ontonotes.zip'
    if not archive.exists():
        previous = Path.home() / '.pkuseg/spacy_ontonotes.zip'
        if previous.exists() and sha(previous) == SHA:
            shutil.copyfile(previous, archive)
        else:
            subprocess.run(['curl.exe', '--fail', '--location', '--retry', '2', '--connect-timeout', '20',
                            '--max-time', '300', '--output', str(archive), URL], check=True)
    assert sha(archive) == SHA
    target = cache / 'spacy_ontonotes'
    if not target.exists():
        target.mkdir()
        with zipfile.ZipFile(archive) as zipped:
            for item in zipped.infolist():
                assert (target / item.filename).resolve().is_relative_to(target.resolve())
            zipped.extractall(target)
    hub = MODEL / 'models--ResembleAI--chatterbox'
    snapshot = hub / 'snapshots' / REVISION
    snapshot.mkdir(parents=True, exist_ok=True)
    mapping = MODEL / 'Cangjie5_TC.json'
    destination = snapshot / mapping.name
    if destination.exists():
        assert sha(destination) == sha(mapping)
    else:
        shutil.copyfile(mapping, destination)
    pointer = hub / 'refs/main'
    pointer.parent.mkdir(exist_ok=True)
    if pointer.exists():
        assert pointer.read_text(encoding='utf-8').strip() == REVISION
    pointer.write_text(REVISION, encoding='utf-8')
    paths = [path for path in cache.rglob('*') if path.is_file()] + [destination, pointer]
    record = {'pkusegSource': URL, 'pkusegPublishedSha256': SHA, 'usedForRussianText': False,
              'note': 'Unconditionally constructed Chinese helper. Initial run downloaded it to the upstream user cache; future run.ps1 uses this local copy. Cangjie mapping is also pinned in the model-local HF cache. Neither helper is used on ru input.',
              'files': {path.relative_to(ROOT).as_posix(): sha(path) for path in sorted(paths)}}
    lock = Path(__file__).parent / 'aux-lock.json'
    if lock.exists():
        assert json.loads(lock.read_text(encoding='utf-8')) == record
    lock.write_text(json.dumps(record, indent=2) + '\n', encoding='utf-8')
    print('Auxiliary assets pinned: ' + str(len(record['files'])))


if __name__ == '__main__':
    main()

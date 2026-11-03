"""Preserve prior research assets before testing official Chatterbox V3."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/chatterbox-multilingual-v3'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    FOLDER.mkdir(parents=True, exist_ok=True)
    destination = FOLDER / 'preservation.json'
    if destination.exists():
        previous = json.loads(destination.read_text(encoding='utf-8'))
        for name, digest in previous['sha256'].items():
            assert sha(ROOT / name) == digest, name
        print('Verified previous assets: ' + str(len(previous['sha256'])))
        return
    old = json.loads((ROOT / 'audio-examples/cosyvoice3-local/preservation.json').read_text(encoding='utf-8'))
    paths = {ROOT / name for name in old['sha256']}
    paths.update(path for path in (ROOT / 'audio-examples/cosyvoice3-local').iterdir() if path.suffix in ('.json', '.log', '.txt', '.wav'))
    for name in ('model-q8_0-lock.json', 'native-cpu-lock.json'):
        lock_path = ROOT / 'ml/cosyvoice-tts' / name
        lock = json.loads(lock_path.read_text(encoding='utf-8'))
        paths.add(lock_path)
        paths.update(ROOT / lock['directory'] / relative for relative in lock['files'])
    hashes = {path.relative_to(ROOT).as_posix(): sha(path) for path in sorted(paths)}
    for name, digest in old['sha256'].items():
        assert hashes[Path(name).as_posix()] == digest
    destination.write_text(json.dumps({'sha256': hashes, 'intentionalUpdates': 'Research code, HANDOFF and derived reports/HTML; prior media/models/runtime remain unchanged.'}, indent=2) + '\n', encoding='utf-8')
    print('Preserved previous assets: ' + str(len(hashes)))


if __name__ == '__main__':
    main()

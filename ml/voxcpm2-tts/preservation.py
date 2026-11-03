"""Extend the prior immutable-media/model preservation chain for VoxCPM2."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/voxcpm2-local'

def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def main():
    FOLDER.mkdir(parents=True, exist_ok=True)
    target = FOLDER / 'preservation.json'
    if target.exists():
        previous = json.loads(target.read_text(encoding='utf-8'))
        for name, digest in previous['sha256'].items():
            assert sha(ROOT / name) == digest, name
        print('Verified previous assets: ' + str(len(previous['sha256'])))
        return
    old = json.loads((ROOT / 'audio-examples/chatterbox-multilingual-v3/preservation.json').read_text(encoding='utf-8'))
    paths = {ROOT / name for name in old['sha256']}
    paths.update(p for p in (ROOT / 'audio-examples/chatterbox-multilingual-v3').iterdir() if p.suffix in ('.json', '.wav', '.txt', '.log'))
    for label in ('model-lock.json', 'aux-lock.json'):
        lock_path = ROOT / 'ml/chatterbox-tts' / label
        lock = json.loads(lock_path.read_text(encoding='utf-8'))
        paths.add(lock_path)
        if label == 'model-lock.json':
            paths.update(ROOT / lock['directory'] / name for name in lock['files'])
        else:
            paths.update(ROOT / name for name in lock['files'])
    hashes = {p.relative_to(ROOT).as_posix(): sha(p) for p in sorted(paths)}
    for name, digest in old['sha256'].items():
        assert hashes[Path(name).as_posix()] == digest
    target.write_text(json.dumps({'sha256': hashes, 'intentionalUpdates': 'HANDOFF, research summaries and derived HTML may be updated; prior media/models/runtime unchanged.'}, indent=2) + '\n', encoding='utf-8')
    print('Preserved previous assets: ' + str(len(hashes)))

if __name__ == '__main__':
    main()

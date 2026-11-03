"""Protect previous speech/model/runtime assets before CosyVoice research."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/cosyvoice3-local'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    FOLDER.mkdir(parents=True, exist_ok=True)
    target = FOLDER / 'preservation.json'
    if target.exists():
        saved = json.loads(target.read_text(encoding='utf-8'))
        for name, digest in saved['sha256'].items():
            assert sha(ROOT / name) == digest, name
        print('Verified previous files: ' + str(len(saved['sha256'])))
        return
    old = json.loads((ROOT / 'audio-examples/qwen3-tts-1.7b-20261103/preservation.json').read_text(encoding='utf-8'))
    paths = {ROOT / name for name in old['sha256']}
    paths.update(path for path in (ROOT / 'audio-examples/qwen3-tts-1.7b-20261103').iterdir() if path.suffix in ('.wav', '.json', '.txt', '.log'))
    lock = json.loads((ROOT / 'ml/tts/model-1.7b-lock.json').read_text(encoding='utf-8'))
    paths.update(ROOT / '.models/qwen3-tts-1.7b-customvoice' / name for name in lock['files'])
    paths.add(ROOT / 'ml/tts/model-1.7b-lock.json')
    hashes = {path.relative_to(ROOT).as_posix(): sha(path) for path in sorted(paths)}
    for name, digest in old['sha256'].items():
        assert hashes[Path(name).as_posix()] == digest, name
    target.write_text(json.dumps({'sha256': hashes, 'intentionalUpdates': 'Research code, derived report/listening HTML and HANDOFF; no historical media/model/runtime changes.'}, indent=2) + '\n', encoding='utf-8')
    print('Preserved previous files: ' + str(len(hashes)))


if __name__ == '__main__':
    main()

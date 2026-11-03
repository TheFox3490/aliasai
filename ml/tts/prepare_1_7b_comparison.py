"""Freeze unchanged comparison assets and verify exact input texts for Qwen 1.7B."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-1.7b-20261103'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    config = json.loads((ROOT / 'ml/tts/benchmark-1.7b-cases.json').read_text(encoding='utf-8'))
    for case in config['cases']:
        source = json.loads((ROOT / case['source']).read_text(encoding='utf-8'))
        assert case['text'] == next(row['text'] for row in source['cases'] if row['id'] == case['id'])
    FOLDER.mkdir(parents=True, exist_ok=True)
    target = FOLDER / 'preservation.json'
    old = json.loads((ROOT / 'audio-examples/qwen3-tts-number-probes-20261103/preservation.json').read_text(encoding='utf-8'))
    if target.exists():
        saved = json.loads(target.read_text(encoding='utf-8'))
        for name, digest in saved['sha256'].items():
            assert sha(ROOT / name) == digest, name
        print('Verified previous assets: ' + str(len(saved['sha256'])))
        return
    paths = {ROOT / name for name in old['sha256']}
    paths.update(path for path in (ROOT / 'audio-examples/qwen3-tts-number-probes-20261103').iterdir() if path.suffix in ('.wav', '.txt', '.json', '.log'))
    lock = json.loads((ROOT / 'ml/tts/model-lock.json').read_text(encoding='utf-8'))
    paths.update(ROOT / '.models/qwen3-tts-0.6b-customvoice' / name for name in lock['files'])
    paths.update(ROOT / name for name in ('ml/tts/model-lock.json', 'ml/tts/uv.lock', 'ml/tts/number-probes.json', 'ml/tts/benchmark-cases.json'))
    hashes = {path.relative_to(ROOT).as_posix(): sha(path) for path in sorted(paths)}
    for name, digest in old['sha256'].items():
        assert hashes[Path(name).as_posix()] == digest, name
    target.write_text(json.dumps({'sha256': hashes, 'intentionalUpdates': 'Derived listening HTML/reports and research source code; historical media/model/runtime assets remain unchanged.'}, indent=2) + '\n', encoding='utf-8')
    print('Preserved previous assets: ' + str(len(hashes)))


if __name__ == '__main__':
    main()

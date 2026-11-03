"""Freeze the Qwen/OmniVoice comparison inputs and preserve existing assets."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-number-probes-20261103'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    config = json.loads((ROOT / 'ml/tts/number-probes.json').read_text(encoding='utf-8'))
    source = json.loads((ROOT / config['sourceCasesFile']).read_text(encoding='utf-8'))
    for case in config['cases']:
        assert case['text'] == next(row['text'] for row in source['cases'] if row['id'] == case['id'])
        original = json.loads((ROOT / 'audio-examples/omnivoice-cpu' / ('native-f16-fa-listening-n8-' + case['id'] + '.json')).read_text(encoding='utf-8'))
        assert case['text'] == original['text'] == original['effectiveText']
    target = FOLDER / 'preservation.json'
    FOLDER.mkdir(parents=True, exist_ok=True)
    if target.exists():
        previous = json.loads(target.read_text(encoding='utf-8'))
        for name, digest in previous['sha256'].items():
            assert sha(ROOT / name) == digest, name
        print('Verified previous files: ' + str(len(previous['sha256'])))
        return
    previous = json.loads((ROOT / 'audio-examples/omnivoice-cpu/preservation.json').read_text(encoding='utf-8'))
    paths = {ROOT / name for name in previous['sha256']}
    paths.update(path for path in (ROOT / 'audio-examples/omnivoice-cpu').iterdir() if path.is_file() and path.suffix in ('.wav', '.json', '.log', '.txt'))
    for lock_name in ('model-lock.json', 'native-lock.json'):
        lock = json.loads((ROOT / 'ml/omnivoice-tts' / lock_name).read_text(encoding='utf-8'))
        paths.update(ROOT / lock['directory'] / name for name in lock['files'])
    hashes = {path.relative_to(ROOT).as_posix(): sha(path) for path in sorted(paths)}
    for name, digest in previous['sha256'].items():
        assert hashes[Path(name).as_posix()] == digest, name
    target.write_text(json.dumps({'verifiedFileCount': len(hashes), 'sha256': hashes,
        'intentionalUpdates': ['audio-examples/omnivoice-cpu/index.html', 'docs/research/2026-11-03-omnivoice-local-tts.md', 'docs/research/2026-11-03-omnivoice-local-tts.json']}, indent=2) + '\n', encoding='utf-8')
    print('Preserved previous files: ' + str(len(hashes)))


if __name__ == '__main__':
    main()

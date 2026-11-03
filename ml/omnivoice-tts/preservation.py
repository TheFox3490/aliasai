"""Verify previous speech experiments before/after OmniVoice work."""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TARGET = ROOT / 'audio-examples/omnivoice-cpu/preservation.json'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    if args.verify:
        manifest = json.loads(TARGET.read_text(encoding='utf-8'))
        for name, digest in manifest['sha256'].items():
            if sha(ROOT / name) != digest:
                raise ValueError('Previous file changed: ' + name)
        print('Verified previous files: ' + str(len(manifest['sha256'])))
        return
    if TARGET.exists():
        raise FileExistsError(TARGET)
    previous = json.loads((ROOT / 'audio-examples/moss-tts-nano-onnx/preservation.json').read_text(encoding='utf-8'))
    paths = {ROOT / name for name in previous['sha256']}
    paths.update(path for path in (ROOT / 'audio-examples/moss-tts-nano-onnx').iterdir() if path.is_file())
    paths.update(path for path in (ROOT / 'ml/moss-tts').iterdir() if path.is_file())
    paths.update(path for path in (ROOT / 'docs/research').glob('2026-11-03-moss-tts-nano-onnx-cpu.*'))
    moss = json.loads((ROOT / 'ml/moss-tts/model-lock.json').read_text(encoding='utf-8'))
    for model in moss['models']:
        paths.update(ROOT / model['directory'] / name for name in model['files'])
    paths.update(ROOT / moss['sourceDirectory'] / name for name in moss['sourceFiles'])
    hashes = {path.relative_to(ROOT).as_posix(): sha(path) for path in sorted(paths)}
    for name, digest in previous['sha256'].items():
        if hashes[Path(name).as_posix()] != digest:
            raise ValueError('Previous baseline differs: ' + name)
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(json.dumps({'verifiedFileCount': len(hashes), 'sha256': hashes}, indent=2) + '\n', encoding='utf-8')
    print('Snapshotted previous files: ' + str(len(hashes)))


if __name__ == '__main__':
    main()

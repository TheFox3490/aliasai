"""Snapshot/verify old experiment assets without modifying them."""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TARGET = ROOT / 'audio-examples/moss-tts-nano-onnx/preservation.json'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    if args.verify:
        manifest = json.loads(TARGET.read_text(encoding='utf-8'))
        for relative, digest in manifest['sha256'].items():
            if sha(ROOT / relative) != digest:
                raise ValueError('Previous asset changed: ' + relative)
        print('Verified previous assets: ' + str(len(manifest['sha256'])))
        return
    if TARGET.exists():
        raise FileExistsError(TARGET)
    old = json.loads((ROOT / 'audio-examples/silero-tts-v5_6-ru/preservation.json').read_text(encoding='utf-8'))
    paths = {ROOT / path for path in old['sha256']}
    for folder in ('audio-examples/silero-tts-v5_6-ru', 'audio-examples/qwen3-tts-benchmark-20261102'):
        paths.update(path for path in (ROOT / folder).iterdir() if path.is_file())
    paths.update(ROOT / name for name in ('ml/tts/uv.lock', 'ml/silero-tts/uv.lock'))
    hashes = {path.relative_to(ROOT).as_posix(): sha(path) for path in sorted(paths)}
    for relative, digest in old['sha256'].items():
        if hashes[Path(relative).as_posix()] != digest:
            raise ValueError('Existing baseline differs: ' + relative)
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(json.dumps({'verifiedFileCount': len(hashes), 'sha256': hashes}, indent=2) + '\n', encoding='utf-8')
    print('Snapshotted previous assets: ' + str(len(hashes)))


if __name__ == '__main__':
    main()

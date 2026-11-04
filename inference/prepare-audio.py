"""Prepare optional audio.cpp checkpoints using the existing project locks."""
import hashlib
import json
import os
from pathlib import Path
import sys

from huggingface_hub import snapshot_download

os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
ROOT = Path(__file__).resolve().parents[1]


def main():
    name = sys.argv[1]
    lock_path = {'omni': 'ml/omnivoice-tts/model-lock.json', 'cosy': 'ml/cosyvoice-tts/model-q8_0-lock.json'}[name]
    lock = json.loads((ROOT / lock_path).read_text('utf-8'))
    directory = ROOT / lock['directory']
    prefix = '' if name == 'omni' else 'CosyVoice3-GGUF/'
    snapshot = Path(snapshot_download(lock['repository'], revision=lock['revision'],
                                     allow_patterns=[prefix + file for file in lock['files']]))
    for file, expected in lock['files'].items():
        source = snapshot / (prefix + file)
        with source.open('rb') as stream:
            if source.stat().st_size != expected['bytes'] or hashlib.file_digest(stream, 'sha256').hexdigest() != expected['sha256']:
                raise ValueError(f'Unexpected model file: {file}')
        target = directory / file
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists() or target.stat().st_size != expected['bytes']:
            from shutil import copyfile
            temporary = target.with_suffix(target.suffix + '.part')
            copyfile(source, temporary)
            temporary.replace(target)


if __name__ == '__main__':
    main()

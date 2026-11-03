"""Pin official OmniVoice model, codec, source and prior synthetic reference."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / '.runtime/omnivoice-source'
SOURCE_REVISION = '08be0b4ccbac3e13e374e86fbfead4b4cac343e2'
REVISION = 'c5fdb5ccb189668d56333f77ba2629f4cd7535f4'
DIRECTORY = ROOT / '.models/omnivoice'
LOCK = ROOT / 'ml/omnivoice-tts/model-lock.json'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    from huggingface_hub import snapshot_download
    if subprocess.check_output(['git', '-C', str(SOURCE), 'rev-parse', 'HEAD'], text=True).strip() != SOURCE_REVISION:
        raise ValueError('Upstream source revision differs')
    if subprocess.check_output(['git', '-C', str(SOURCE), 'status', '--porcelain'], text=True).strip():
        raise ValueError('Upstream source is modified')
    previous = json.loads(LOCK.read_text(encoding='utf-8')) if LOCK.exists() else None
    if not previous:
        snapshot_download('k2-fsa/OmniVoice', revision=REVISION, local_dir=DIRECTORY)
    files = {}
    for path in sorted(DIRECTORY.rglob('*')):
        relative = path.relative_to(DIRECTORY)
        if not path.is_file() or '.cache' in relative.parts or path.name == '.gitattributes':
            continue
        files[relative.as_posix()] = {'bytes': path.stat().st_size, 'sha256': sha(path)}
    source_files = {}
    paths = [SOURCE / name for name in ('LICENSE', 'README.md', 'pyproject.toml')]
    paths += sorted((SOURCE / 'omnivoice').rglob('*.py'))
    for path in paths:
        source_files[path.relative_to(SOURCE).as_posix()] = {'bytes': path.stat().st_size, 'sha256': sha(path)}
    ref = json.loads((ROOT / 'audio-examples/qwen3-tts-benchmark-20261102/python-short.json').read_text(encoding='utf-8'))
    reference = {'path': Path(ref['wav']['path']).as_posix(), 'sha256': ref['wav']['sha256'],
                 'text': json.loads((ROOT / 'ml/tts/benchmark-cases.json').read_text(encoding='utf-8'))['cases'][0]['text'],
                 'provenance': 'Previously generated SYNTHETIC Qwen Aiden Russian reference; not a human recording.'}
    if sha(ROOT / reference['path']) != reference['sha256']:
        raise ValueError('Synthetic reference changed')
    manifest = {'repository': 'k2-fsa/OmniVoice', 'revision': REVISION,
                'directory': DIRECTORY.relative_to(ROOT).as_posix(), 'files': files,
                'sourceRepository': 'https://github.com/k2-fsa/OmniVoice', 'sourceRevision': SOURCE_REVISION,
                'sourceDirectory': SOURCE.relative_to(ROOT).as_posix(), 'sourceFiles': source_files,
                'reference': reference,
                'licenseNote': 'Code Apache-2.0; model card states CC-BY-NC for main weights. Separate audio_tokenizer/LICENSE is preserved. Research experiment only.'}
    if previous and manifest != previous:
        raise ValueError('Pinned files/manifest differ')
    LOCK.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'revision': REVISION, 'sourceRevision': SOURCE_REVISION,
                      'fileCount': len(files), 'bytes': sum(item['bytes'] for item in files.values())}, indent=2))


if __name__ == '__main__':
    main()

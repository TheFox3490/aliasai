"""Download pinned official ONNX assets; preserve and verify existing files."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / '.runtime/moss-tts-nano-source'
REVISION = '8b7bcc9341b3b4ef3a3a58ba1338a7d85ff133eb'
DIRECTORY = ROOT / '.models/moss-tts-nano-onnx'
LOCK = ROOT / 'ml/moss-tts/model-lock.json'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
REPOS = {
    'OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX': 'f52645cb467506d8e18e746ddd59482685b74e58',
    'OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX': 'ceff0d0749bfb3fa2d61149794ec6feef0d1e1ae',
}


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    from huggingface_hub import snapshot_download
    actual = subprocess.check_output(['git', '-C', str(SOURCE), 'rev-parse', 'HEAD'], text=True).strip()
    if actual != REVISION:
        raise ValueError('Unexpected upstream source revision')
    if subprocess.check_output(['git', '-C', str(SOURCE), 'status', '--porcelain'], text=True).strip():
        raise ValueError('Upstream source has local changes')
    previous = json.loads(LOCK.read_text(encoding='utf-8')) if LOCK.exists() else None
    downloads = []
    for repo, revision in REPOS.items():
        target = DIRECTORY / repo.split('/')[1]
        if not previous:
            snapshot_download(repo, revision=revision, local_dir=target)
        files = {}
        for path in sorted(target.iterdir()):
            if not path.is_file() or path.name == '.gitattributes':
                continue
            files[path.name] = {'bytes': path.stat().st_size, 'sha256': sha(path)}
        if not files:
            raise ValueError('Missing assets: ' + repo)
        downloads.append({'repository': repo, 'revision': revision,
                          'directory': target.relative_to(ROOT).as_posix(), 'files': files})
    source_files = {}
    for name in ('README.md', 'LICENSE', 'ort_cpu_runtime.py', 'onnx_tts_runtime.py',
                 'text_normalization_pipeline.py', 'tts_robust_normalizer_single_script.py',
                 'moss_tts_nano/defaults.py', 'moss_tts_nano/__init__.py'):
        path = SOURCE / name
        source_files[name] = {'bytes': path.stat().st_size, 'sha256': sha(path)}
    manifest = {'sourceRepository': 'https://github.com/OpenMOSS/MOSS-TTS-Nano',
                'sourceRevision': REVISION, 'sourceDirectory': SOURCE.relative_to(ROOT).as_posix(),
                'sourceFiles': source_files, 'directory': DIRECTORY.relative_to(ROOT).as_posix(),
                'models': downloads}
    if previous and manifest != previous:
        raise ValueError('Pinned assets differ from committed lock')
    LOCK.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'sourceRevision': REVISION, 'models': [
        {'repo': row['repository'], 'bytes': sum(v['bytes'] for v in row['files'].values())}
        for row in downloads]}, indent=2), flush=True)
    tts = DIRECTORY / 'MOSS-TTS-Nano-100M-ONNX'
    browser = json.loads((tts / 'browser_poc_manifest.json').read_text(encoding='utf-8'))
    print(json.dumps({'voices': [{k: v for k, v in voice.items() if k != 'prompt_audio_codes'}
                                for voice in browser['builtin_voices']],
                      'generationDefaults': browser['generation_defaults'],
                      'modelFiles': browser['model_files']}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()

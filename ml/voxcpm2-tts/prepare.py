"""Download pinned official VoxCPM2 assets and source; no app integration."""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
MODEL = ROOT / '.models/voxcpm2'
REVISION = '32279effe8c19989596f05d353d1447f51d9e915'
SOURCE_REVISION = 'cce58a5b59303c9bd63d12f23afe6a49a4a80c59'
FILES = ['README.md', 'config.json', 'model.safetensors', 'audiovae.pth',
         'special_tokens_map.json', 'tokenization_voxcpm2.py', 'tokenizer.json', 'tokenizer_config.json']
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)

def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def curl(url, path):
    subprocess.run(['curl.exe', '--fail', '--location', '--retry', '3', '--connect-timeout', '20',
                    '--max-time', '600', '--output', str(path), url], check=True)

def main():
    models_only = '--models-only' in sys.argv
    folder = ROOT / '.runtime/voxcpm-source'
    archive = ROOT / '.runtime' / f'voxcpm-{SOURCE_REVISION}.zip'
    if not models_only and not archive.exists():
        partial = archive.with_suffix('.zip.partial')
        curl(f'https://codeload.github.com/OpenBMB/VoxCPM/zip/{SOURCE_REVISION}', partial)
        partial.replace(archive)
    if not models_only and not folder.exists():
        folder.mkdir()
        with zipfile.ZipFile(archive) as zipped:
            for member in zipped.infolist():
                target = folder / Path(*Path(member.filename).parts[1:])
                assert target.resolve().is_relative_to(folder.resolve())
                if member.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with zipped.open(member) as source, target.open('xb') as output:
                        shutil.copyfileobj(source, output)
    source = {'repository': 'OpenBMB/VoxCPM', 'revision': SOURCE_REVISION,
              'directory': folder.relative_to(ROOT).as_posix(), 'archiveSha256': sha(archive),
              'files': {p.relative_to(folder).as_posix(): sha(p) for p in sorted(folder.rglob('*'))
                        if p.is_file() and not any(x in ('__pycache__', 'build', 'dist') or x.endswith('.egg-info') for x in p.relative_to(folder).parts)}} if not models_only else None
    source_lock = HERE / 'source-lock.json'
    if source is not None and source_lock.exists():
        assert json.loads(source_lock.read_text(encoding='utf-8')) == source
    if source is not None:
        source_lock.write_text(json.dumps(source, indent=2) + '\n', encoding='utf-8')
    print('SOURCE ' + SOURCE_REVISION)
    lock_path = HERE / 'model-lock.json'
    previous = json.loads(lock_path.read_text(encoding='utf-8')) if lock_path.exists() else None
    if not previous:
        info_path = ROOT / 'artifacts/voxcpm2-model-api.json'
        if not info_path.exists():
            curl(f'https://huggingface.co/api/models/openbmb/VoxCPM2/revision/{REVISION}?blobs=true', info_path)
        info = json.loads(info_path.read_text(encoding='utf-8'))
        assert info['sha'] == REVISION
    else:
        assert previous['revision'] == REVISION
    spec = importlib.util.spec_from_file_location('download_helper', ROOT / 'ml/cosyvoice-tts/prepare.py')
    helper = importlib.util.module_from_spec(spec); spec.loader.exec_module(helper)
    MODEL.mkdir(parents=True, exist_ok=True)
    entries = {}
    for name in FILES:
        if previous:
            expected_size = previous['files'][name]['bytes']
            digest = previous['files'][name]['sha256']
            blob = None
        else:
            entry = next(r for r in info['siblings'] if r['rfilename'] == name)
            expected_size = entry['size']; digest = entry.get('lfs', {}).get('sha256')
            blob = entry.get('blobId') if not digest else None
        target = MODEL / name
        if not target.exists():
            partial = target.with_suffix(target.suffix + '.partial')
            url = f'https://huggingface.co/openbmb/VoxCPM2/resolve/{REVISION}/{name}?download=true'
            print('DOWNLOAD ' + name)
            if expected_size > 64 * 1024 * 1024:
                helper.parallel_download(url, partial, expected_size, digest)
            else:
                curl(url, partial)
            assert partial.stat().st_size == expected_size
            if digest:
                assert sha(partial) == digest
            if blob:
                data = partial.read_bytes()
                assert hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest() == blob
            partial.replace(target)
        assert target.stat().st_size == expected_size
        if digest:
            assert sha(target) == digest
        if blob:
            data = target.read_bytes()
            assert hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest() == blob
        entries[name] = {'bytes': target.stat().st_size, 'sha256': sha(target)}
    reference = json.loads((ROOT / 'ml/omnivoice-tts/model-lock.json').read_text(encoding='utf-8'))['reference']
    assert sha(ROOT / reference['path']) == reference['sha256']
    result = {'repository': 'openbmb/VoxCPM2', 'revision': REVISION, 'directory': MODEL.relative_to(ROOT).as_posix(),
              'files': entries, 'reference': reference}
    if previous:
        assert previous == result
    lock_path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print('MODEL VERIFIED ' + str(sum(r['bytes'] for r in entries.values())))

if __name__ == '__main__':
    main()

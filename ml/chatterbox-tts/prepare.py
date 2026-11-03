"""Pin official Chatterbox Multilingual V3 sources and weights separately."""
import argparse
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
MODEL = ROOT / '.models/chatterbox-multilingual-v3'
REVISION = '5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18'
SOURCE_REVISIONS = {
    'chatterbox': ('resemble-ai/chatterbox', '5de7a54aa4e5e2baadb0182dde554908b48b85c2'),
    'perth': ('resemble-ai/Perth', 'ff1c8ac55a976971245cdd53c18d6131ca00d993'),
}
FILES = ['t3_mtl23ls_v3.safetensors', 's3gen.pt', 've.pt', 'conds.pt',
         'grapheme_mtl_merged_expanded_v1.json', 'Cangjie5_TC.json', 'README.md']
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def curl(url, path):
    subprocess.run(['curl.exe', '--fail', '--location', '--retry', '3', '--retry-delay', '2',
                    '--connect-timeout', '20', '--max-time', '600', '--output', str(path), url], check=True)


def prepare_sources():
    entries = {}
    for label, (repo, revision) in SOURCE_REVISIONS.items():
        folder = ROOT / '.runtime' / ('chatterbox-source' if label == 'chatterbox' else 'chatterbox-perth-source')
        archive = ROOT / '.runtime' / f'{label}-{revision}.zip'
        if not archive.exists():
            partial = archive.with_suffix('.zip.partial')
            curl(f'https://codeload.github.com/{repo}/zip/{revision}', partial)
            partial.replace(archive)
        if not folder.exists():
            folder.mkdir()
            with zipfile.ZipFile(archive) as zipped:
                for member in zipped.infolist():
                    relative = Path(*Path(member.filename).parts[1:])
                    target = folder / relative
                    if not target.resolve().is_relative_to(folder.resolve()):
                        raise ValueError('Unsafe source archive path')
                    if member.is_dir():
                        target.mkdir(parents=True, exist_ok=True)
                    else:
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with zipped.open(member) as source, target.open('xb') as output:
                            shutil.copyfileobj(source, output)
        files = {path.relative_to(folder).as_posix(): sha(path) for path in sorted(folder.rglob('*'))
                 if path.is_file() and not any(part in ('__pycache__', 'build', 'dist', '.pytest_cache') or part.endswith('.egg-info') for part in path.relative_to(folder).parts)}
        entries[label] = {'repository': repo, 'revision': revision, 'directory': folder.relative_to(ROOT).as_posix(),
                          'archiveSha256': sha(archive), 'files': files}
        print('SOURCE ' + label + ' ' + revision, flush=True)
    lock = HERE / 'source-lock.json'
    if lock.exists():
        assert json.loads(lock.read_text(encoding='utf-8')) == entries, 'Pinned source changed'
    lock.write_text(json.dumps(entries, indent=2) + '\n', encoding='utf-8')


def prepare_models():
    previous_path = HERE / 'model-lock.json'
    previous = json.loads(previous_path.read_text(encoding='utf-8')) if previous_path.exists() else None
    if previous:
        assert previous['repository'] == 'ResembleAI/chatterbox' and previous['revision'] == REVISION and previous['t3Model'] == 'v3'
    else:
        info_path = ROOT / 'artifacts/chatterbox-model-api.json'
        info_path.parent.mkdir(exist_ok=True)
        if not info_path.exists():
            curl(f'https://huggingface.co/api/models/ResembleAI/chatterbox/revision/{REVISION}?blobs=true', info_path)
        info = json.loads(info_path.read_text(encoding='utf-8'))
        assert info['sha'] == REVISION
    MODEL.mkdir(parents=True, exist_ok=True)
    spec = importlib.util.spec_from_file_location('aliasai_pinned_range_download', ROOT / 'ml/cosyvoice-tts/prepare.py')
    helper = importlib.util.module_from_spec(spec); spec.loader.exec_module(helper)
    entries = {}
    for name in FILES:
        if previous:
            expected_size = previous['files'][name]['bytes']
            expected_sha = previous['files'][name]['sha256']
            expected_blob = None
        else:
            remote = next(row for row in info['siblings'] if row['rfilename'] == name)
            expected_size = remote['size']
            expected_sha = remote.get('lfs', {}).get('sha256')
            expected_blob = remote.get('blobId') if not expected_sha else None
        target = MODEL / name
        url = f'https://huggingface.co/ResembleAI/chatterbox/resolve/{REVISION}/{name}?download=true'
        if not target.exists():
            partial = target.with_suffix(target.suffix + '.partial')
            print('DOWNLOAD ' + name, flush=True)
            if expected_size > 64 * 1024 * 1024:
                helper.parallel_download(url, partial, expected_size, expected_sha)
            else:
                curl(url, partial)
            assert partial.stat().st_size == expected_size
            if expected_sha:
                assert sha(partial) == expected_sha
            partial.replace(target)
        assert target.stat().st_size == expected_size
        if expected_sha:
            assert sha(target) == expected_sha
        if expected_blob:
            data = target.read_bytes()
            assert hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest() == expected_blob
        entries[name] = {'bytes': target.stat().st_size, 'sha256': sha(target)}
    manifest = {'repository': 'ResembleAI/chatterbox', 'revision': REVISION, 't3Model': 'v3',
                'directory': MODEL.relative_to(ROOT).as_posix(), 'files': entries}
    if previous:
        assert previous == manifest
    previous_path.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'modelBytes': sum(row['bytes'] for row in entries.values()), 'files': len(entries)}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--only', choices=('sources', 'models', 'all'), default='all')
    args = parser.parse_args()
    if args.only in ('sources', 'all'):
        prepare_sources()
    if args.only in ('models', 'all'):
        prepare_models()


if __name__ == '__main__':
    main()

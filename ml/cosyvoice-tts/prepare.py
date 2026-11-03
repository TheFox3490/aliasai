"""Pinned audio.cpp CosyVoice3 GGUF package, isolated from prior TTS assets."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / '.models/cosyvoice3-0.5b-gguf'
REPOSITORY = 'audio-cpp/audio.cpp-gguf'
REVISION = '874fcb41ececda20bcbc0782d6b4ea7f7d069ea8'
FILES = {
    'q8_0': ('cosyvoice3-q8_0.gguf', 2257658336, 'd13bd731ead92d6d514d5749d9b59ea1b3ae735569fa46978250caaf5c983133'),
    'f32': ('cosyvoice3-f32.gguf', 6995036864, '68f8242bab325e8de1c80e179444b1f758248951d4283d8124e03fe182e74f34'),
}
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def parallel_download(url, temporary, size, digest):
    import requests
    offset = temporary.stat().st_size if temporary.exists() else 0
    assert offset <= size
    cache = temporary.parent / (temporary.name + '.chunks')
    cache.mkdir(exist_ok=True)
    block_size = 64 * 1024 * 1024
    ranges = [(start, min(size, start + block_size) - 1) for start in range(offset, size, block_size)]
    def fetch(bounds):
        first, last = bounds
        path = cache / f'{first}-{last}.part'
        for attempt in range(5):
            # Seek on an open handle also works while Windows directory size metadata is stale.
            with path.open('ab') as stream:
                start = first + stream.tell()
                assert start <= last + 1
                if start == last + 1:
                    return path
                try:
                    with requests.get(url + f'&range_start={start}', headers={'Range': f'bytes={start}-{last}'},
                                      timeout=(20, 60), stream=True) as response:
                        response.raise_for_status()
                        if response.status_code != 206 or response.headers.get('Content-Range') != f'bytes {start}-{last}/{size}':
                            raise ValueError('Unexpected ranged response')
                        for block in response.iter_content(1024 * 1024):
                            if first + stream.tell() + len(block) > last + 1:
                                raise ValueError('Download exceeds expected chunk')
                            stream.write(block)
                    if first + stream.tell() == last + 1:
                        print(f'CHUNK {first}-{last} complete', flush=True)
                        return path
                except requests.RequestException as error:
                    print(f'CHUNK {first}: {type(error).__name__}, retry', flush=True)
            time.sleep(2)
        raise RuntimeError('Range download incomplete')
    with ThreadPoolExecutor(max_workers=4) as pool:
        chunks = list(pool.map(fetch, ranges))
    assembled = temporary.with_suffix('.assembled')
    with assembled.open('wb') as output:
        if temporary.exists():
            with temporary.open('rb') as source:
                shutil.copyfileobj(source, output, 4 * 1024 * 1024)
        for path in chunks:
            with path.open('rb') as source:
                shutil.copyfileobj(source, output, 4 * 1024 * 1024)
    if assembled.stat().st_size != size or sha(assembled) != digest:
        raise ValueError('Parallel download size/SHA mismatch')
    assembled.replace(temporary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--precision', choices=FILES, default='q8_0')
    parser.add_argument('--parallel-download', action='store_true', help='Resume four ranged official HF transfers if one stream is slow')
    args = parser.parse_args()
    name, size, digest = FILES[args.precision]
    FOLDER.mkdir(parents=True, exist_ok=True)
    target = FOLDER / name
    url = f'https://huggingface.co/{REPOSITORY}/resolve/{REVISION}/CosyVoice3-GGUF/{name}?download=true'
    if not target.exists():
        temporary = target.with_suffix('.gguf.partial')
        print('DOWNLOAD ' + name, flush=True)
        if args.parallel_download:
            parallel_download(url, temporary, size, digest)
        else:
            subprocess.run(['curl.exe', '--fail', '--location', '--retry', '3', '--retry-delay', '2',
                            '--connect-timeout', '20', '--max-time', '1200', '--continue-at', '-',
                            '--output', str(temporary), url], check=True)
        if temporary.stat().st_size != size or sha(temporary) != digest:
            raise ValueError('Pinned uploader LFS size/SHA mismatch')
        temporary.replace(target)
    if target.stat().st_size != size or sha(target) != digest:
        raise ValueError('CosyVoice GGUF changed')
    native_path = ROOT / 'ml/omnivoice-tts/native-lock.json'
    native = json.loads(native_path.read_text(encoding='utf-8'))
    for filename, entry in native['files'].items():
        assert sha(ROOT / native['directory'] / filename) == entry['sha256'], filename
    reference = json.loads((ROOT / 'ml/omnivoice-tts/model-lock.json').read_text(encoding='utf-8'))['reference']
    assert sha(ROOT / reference['path']) == reference['sha256']
    lock = {'repository': REPOSITORY, 'revision': REVISION, 'precision': args.precision,
            'upstreamModel': 'FunAudioLLM/Fun-CosyVoice3-0.5B-2512',
            'provenanceNote': 'Third-party converted audio.cpp GGUF; original upstream Python inference not implied. Embedded model configuration is inspected separately.',
            'directory': FOLDER.relative_to(ROOT).as_posix(), 'files': {name: {'bytes': size, 'sha256': digest}},
            'url': url, 'nativeLockPath': native_path.relative_to(ROOT).as_posix(), 'nativeLockSha256': sha(native_path),
            'reference': reference}
    lock_path = Path(__file__).parent / ('model-' + args.precision + '-lock.json')
    if lock_path.exists():
        assert json.loads(lock_path.read_text(encoding='utf-8')) == lock
    lock_path.write_text(json.dumps(lock, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'model': name, 'bytes': size, 'sha256': digest, 'reference': reference['path']}), flush=True)


if __name__ == '__main__':
    main()

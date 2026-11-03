"""Independent full-WAV Whisper checks for suspicious GigaAM transcripts."""
import hashlib
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/moss-tts-nano-onnx'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TOKENIZERS_PARALLELISM='false')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    from faster_whisper import WhisperModel
    lock_file = ROOT / 'ml/model-lock.json'
    lock = json.loads(lock_file.read_text(encoding='utf-8'))
    model_dir = ROOT / '.models/faster-whisper-small'
    for name, entry in lock['files'].items():
        if sha(model_dir / name) != entry['sha256']:
            raise ValueError('Whisper model changed')
    options = {'language': 'ru', 'beam_size': 5, 'best_of': 5, 'temperature': 0.0,
               'condition_on_previous_text': False, 'vad_filter': False, 'initial_prompt': None,
               'prefix': None, 'hotwords': None}
    destination = FOLDER / 'whisper-diagnostics.json'
    report = json.loads(destination.read_text(encoding='utf-8')) if destination.exists() else {
        'modelLockSha256': sha(lock_file), 'model': lock['repository'], 'revision': lock['revision'],
        'options': options, 'results': [],
        'note': 'Independent full WAV after all TTS timing. Russian Whisper small INT8, no source-text hints. This is still ASR, not a human listening assessment.'}
    if report['modelLockSha256'] != sha(lock_file) or report['options'] != options:
        raise ValueError('Saved diagnostic settings changed')
    model = WhisperModel(str(model_dir), device='cpu', compute_type='int8', cpu_threads=8, num_workers=1, local_files_only=True)
    identifiers = []
    for voice in ('ava', 'qwen-reference'):
        identifiers.append(f'bench-{voice}-t4-s1-iphone')
        identifiers.extend(f'listening-{voice}-t4-s1-{case}' for case in ('hardware', 'numbers', 'date-time'))
    identifiers.extend(('listening-qwen-reference-t4-s1-statement', 'listening-ava-t4-s1-homographs'))
    for identifier in identifiers:
        row = json.loads((FOLDER / (identifier + '.json')).read_text(encoding='utf-8'))
        path = ROOT / row['wav']['path']
        digest = sha(path)
        if digest != row['wav']['sha256']:
            raise ValueError('Source WAV changed')
        previous = next((item for item in report['results'] if item['id'] == identifier), None)
        if previous:
            if previous['sha256'] != digest:
                raise ValueError('Diagnostic source changed')
            continue
        started = time.perf_counter()
        segments, _info = model.transcribe(str(path), **options)
        text = ''.join(segment.text for segment in segments).strip()
        item = {'id': identifier, 'sha256': digest, 'sourceText': row['text'],
                'recognizedText': text, 'elapsedSeconds': time.perf_counter() - started}
        report['results'].append(item)
        destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(item, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()

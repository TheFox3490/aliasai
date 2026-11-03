"""Whisper checks for numbers and mixed-language OmniVoice examples."""
import hashlib
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/omnivoice-cpu'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TOKENIZERS_PARALLELISM='false')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    from faster_whisper import WhisperModel
    lock_path = ROOT / 'ml/model-lock.json'
    lock = json.loads(lock_path.read_text(encoding='utf-8'))
    model_dir = ROOT / '.models/faster-whisper-small'
    for name, item in lock['files'].items():
        if sha(model_dir / name) != item['sha256']:
            raise ValueError('Whisper model changed')
    options = {'language': 'ru', 'beam_size': 5, 'best_of': 5, 'temperature': 0.0,
               'condition_on_previous_text': False, 'vad_filter': False, 'initial_prompt': None,
               'prefix': None, 'hotwords': None}
    target = FOLDER / 'whisper-diagnostics.json'
    report = json.loads(target.read_text(encoding='utf-8')) if target.exists() else {
        'model': lock['repository'], 'revision': lock['revision'], 'modelLockSha256': sha(lock_path),
        'options': options, 'results': [], 'note': 'Independent full WAV, no source-text hints. ASR is not a human listening assessment.'}
    if report['modelLockSha256'] != sha(lock_path) or report['options'] != options:
        raise ValueError('Diagnostic settings changed')
    model = WhisperModel(str(model_dir), device='cpu', compute_type='int8', cpu_threads=8, num_workers=1, local_files_only=True)
    ids = ['native-f16-fa-bench-n32-iphone', 'native-f16-fa-fast-n16-iphone']
    ids += ['native-f16-fa-listening-n8-' + case for case in ('numbers', 'hardware')]
    ids += ['native-f16-fa-normalized-n8-' + case for case in ('numbers', 'hardware')]
    ids += ['native-f16-fa-listening-n32-hardware']
    for identifier in ids:
        row = json.loads((FOLDER / (identifier + '.json')).read_text(encoding='utf-8'))
        wav = ROOT / row['wav']['path']
        if sha(wav) != row['wav']['sha256']:
            raise ValueError('WAV changed')
        previous = next((item for item in report['results'] if item['id'] == identifier), None)
        if previous:
            if previous['sha256'] != row['wav']['sha256']:
                raise ValueError('Diagnostic WAV changed')
            continue
        started = time.perf_counter()
        segments, _info = model.transcribe(str(wav), **options)
        text = ''.join(segment.text for segment in segments).strip()
        item = {'id': identifier, 'sha256': row['wav']['sha256'], 'sourceText': row['text'],
                'effectiveText': row.get('effectiveText', row['text']), 'recognizedText': text,
                'elapsedSeconds': time.perf_counter() - started}
        report['results'].append(item)
        target.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(item, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()

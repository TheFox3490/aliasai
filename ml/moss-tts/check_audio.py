"""Full-WAV GigaAM sanity checks AFTER TTS timing; no transcript hints."""
import hashlib
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/moss-tts-nano-onnx'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    import onnx_asr
    import onnxruntime as ort
    from faster_whisper.audio import decode_audio
    lock_path = ROOT / 'ml/gigaam-model-lock.json'
    lock = json.loads(lock_path.read_text(encoding='utf-8'))
    model_dir = ROOT / '.models/gigaam-v3-ctc-int8'
    for name, entry in lock['files'].items():
        if sha(model_dir / name) != entry['sha256']:
            raise ValueError('ASR model changed')
    samples = []
    for path in sorted(FOLDER.glob('*.json')):
        row = json.loads(path.read_text(encoding='utf-8'))
        if row.get('status') != 'ok' or row['parameters']['threads'] != 4:
            continue
        if row['case']['id'] == 'short-repeat':
            continue
        if row['parameters']['voice'] not in ('Ava', 'Adam', 'qwen-reference'):
            continue
        if sha(ROOT / row['wav']['path']) != row['wav']['sha256']:
            raise ValueError('WAV changed')
        samples.append(row)
    if not samples:
        raise ValueError('No verified samples')
    destination = FOLDER / 'asr-results.json'
    report = json.loads(destination.read_text(encoding='utf-8')) if destination.exists() else {
        'modelLockSha256': sha(lock_path), 'model': lock['repository'], 'revision': lock['revision'],
        'options': {'decoder': 'ctc-greedy', 'threads': 8, 'vad': False, 'hotwords': None},
        'note': 'Full stereo TTS WAV decoded/resampled by PyAV to 16kHz mono; offline onnx-asr API, no app capture limit changes, no reference text or hotwords. ASR cannot judge voice, stress, naturalness or English pronunciation.',
        'results': []}
    if report['modelLockSha256'] != sha(lock_path):
        raise ValueError('ASR lock differs')
    options = ort.SessionOptions()
    options.intra_op_num_threads = 8
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    model = onnx_asr.load_model('gigaam-v3-ctc', model_dir, quantization='int8',
        providers=['CPUExecutionProvider'], sess_options=options,
        preprocessor_config={'use_numpy_preprocessors': True, 'max_concurrent_workers': 1})
    for row in samples:
        previous = next((item for item in report['results'] if item['id'] == row['id']), None)
        if previous:
            if previous['sha256'] != row['wav']['sha256']:
                raise ValueError('ASR source changed')
            continue
        started = time.perf_counter()
        text = model.recognize(decode_audio(str(ROOT / row['wav']['path']), sampling_rate=16000), sample_rate=16000)
        item = {'id': row['id'], 'sha256': row['wav']['sha256'], 'sourceText': row['text'],
                'recognizedText': text, 'elapsedSeconds': time.perf_counter() - started}
        report['results'].append(item)
        destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(item, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()

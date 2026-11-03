"""Independent full-WAV word checks after all OmniVoice timing."""
import hashlib
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/omnivoice-cpu'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def samples():
    result = []
    for path in sorted(FOLDER.glob('*.json')):
        row = json.loads(path.read_text(encoding='utf-8'))
        if row.get('status') == 'ok' and row.get('case', {}).get('id') != 'short-repeat':
            if sha(ROOT / row['wav']['path']) != row['wav']['sha256']:
                raise ValueError('WAV changed')
            result.append(row)
    return result


def main():
    import onnx_asr
    import onnxruntime as ort
    from faster_whisper.audio import decode_audio
    lock_path = ROOT / 'ml/gigaam-model-lock.json'
    lock = json.loads(lock_path.read_text(encoding='utf-8'))
    directory = ROOT / '.models/gigaam-v3-ctc-int8'
    for name, entry in lock['files'].items():
        if sha(directory / name) != entry['sha256']:
            raise ValueError('ASR model changed')
    destination = FOLDER / 'asr-results.json'
    report = json.loads(destination.read_text(encoding='utf-8')) if destination.exists() else {
        'model': lock['repository'], 'revision': lock['revision'], 'modelLockSha256': sha(lock_path),
        'options': {'threads': 8, 'decoder': 'ctc-greedy', 'vad': False, 'hotwords': None},
        'note': 'Full WAV, PyAV mono16kHz preprocessing; no text hints, hotwords or app capture changes. ASR does not score timbre, naturalness, stress or English pronunciation.', 'results': []}
    if report['modelLockSha256'] != sha(lock_path):
        raise ValueError('ASR lock differs')
    options = ort.SessionOptions(); options.intra_op_num_threads = 8; options.inter_op_num_threads = 1
    model = onnx_asr.load_model('gigaam-v3-ctc', directory, quantization='int8', providers=['CPUExecutionProvider'],
        sess_options=options, preprocessor_config={'use_numpy_preprocessors': True, 'max_concurrent_workers': 1})
    for row in samples():
        previous = next((item for item in report['results'] if item['id'] == row['id']), None)
        if previous:
            if previous['sha256'] != row['wav']['sha256']:
                raise ValueError('ASR source changed')
            continue
        started = time.perf_counter()
        text = model.recognize(decode_audio(str(ROOT / row['wav']['path']), sampling_rate=16000), sample_rate=16000)
        item = {'id': row['id'], 'sha256': row['wav']['sha256'], 'sourceText': row['text'],
                'effectiveTexts': [call['texts'] for call in row['iterativeCalls']],
                'recognizedText': text, 'elapsedSeconds': time.perf_counter() - started}
        report['results'].append(item)
        destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(item, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()

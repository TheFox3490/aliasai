"""Full-WAV GigaAM and independent Whisper checks after Qwen synthesis."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-number-probes-20261103'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TOKENIZERS_PARALLELISM='false')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', default=str(FOLDER.relative_to(ROOT)))
    parser.add_argument('--sample-glob', default=None)
    args = parser.parse_args()
    folder = (ROOT / args.output_dir).resolve()
    if not folder.is_relative_to(ROOT / 'audio-examples'):
        parser.error('ASR experiment must stay inside audio-examples')
    if args.sample_glob and ('/' in args.sample_glob or '\\' in args.sample_glob or '..' in args.sample_glob):
        parser.error('Expected a filename glob only')
    import onnx_asr
    import onnxruntime as ort
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio
    paths = sorted(folder.glob(args.sample_glob)) if args.sample_glob else [folder / (engine + '-' + case + '.json')
            for engine in ('vulkan-all', 'python') for case in ('hardware', 'numbers')]
    if not paths:
        raise ValueError('No completed synthesis records')
    rows = [json.loads(path.read_text(encoding='utf-8')) for path in paths]
    for row in rows:
        assert row['valid'] and sha(ROOT / row['wav']['path']) == row['wav']['sha256']
    destination = folder / 'asr-results.json'
    report = json.loads(destination.read_text(encoding='utf-8')) if destination.exists() else {
        'note': 'Full WAV, no source-text hints. GigaAM CTC INT8 and Whisper small INT8 beam5. ASR does not judge accent, stress, timbre or naturalness.', 'gigaam': [], 'whisper': []}
    model_dir = ROOT / '.models/gigaam-v3-ctc-int8'
    gigaam_lock = json.loads((ROOT / 'ml/gigaam-model-lock.json').read_text(encoding='utf-8'))
    whisper_lock = json.loads((ROOT / 'ml/model-lock.json').read_text(encoding='utf-8'))
    whisper_dir = ROOT / '.models/faster-whisper-small'
    for directory, lock in ((model_dir, gigaam_lock), (whisper_dir, whisper_lock)):
        for name, entry in lock['files'].items():
            assert sha(directory / name) == entry['sha256']
    expected_locks = {'gigaam': sha(ROOT / 'ml/gigaam-model-lock.json'), 'whisper': sha(ROOT / 'ml/model-lock.json')}
    if 'modelLockSha256' in report and report['modelLockSha256'] != expected_locks:
        raise ValueError('ASR models changed')
    report['modelLockSha256'] = expected_locks
    options = ort.SessionOptions(); options.intra_op_num_threads = 8; options.inter_op_num_threads = 1
    gigaam = onnx_asr.load_model('gigaam-v3-ctc', model_dir, quantization='int8', providers=['CPUExecutionProvider'],
        sess_options=options, preprocessor_config={'use_numpy_preprocessors': True, 'max_concurrent_workers': 1})
    whisper = WhisperModel(str(whisper_dir), device='cpu', compute_type='int8', cpu_threads=8, num_workers=1, local_files_only=True)
    whisper_options = {'language': 'ru', 'beam_size': 5, 'best_of': 5, 'temperature': 0.0,
                       'condition_on_previous_text': False, 'vad_filter': False,
                       'initial_prompt': None, 'prefix': None, 'hotwords': None}
    report['options'] = {'gigaam': {'threads': 8, 'vad': False, 'hotwords': None}, 'whisper': whisper_options}
    for engine in ('gigaam', 'whisper'):
        for row in rows:
            previous = next((item for item in report[engine] if item['id'] == row['id']), None)
            if previous:
                assert previous['sha256'] == row['wav']['sha256']
                continue
            path = ROOT / row['wav']['path']; started = time.perf_counter()
            if engine == 'gigaam':
                text = gigaam.recognize(decode_audio(str(path), sampling_rate=16000), sample_rate=16000)
            else:
                segments, _info = whisper.transcribe(str(path), **whisper_options)
                text = ''.join(segment.text for segment in segments).strip()
            item = {'id': row['id'], 'sha256': row['wav']['sha256'], 'sourceText': row['case']['text'],
                    'recognizedText': text, 'elapsedSeconds': time.perf_counter() - started}
            report[engine].append(item)
            destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
            print(json.dumps({'engine': engine, **item}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()

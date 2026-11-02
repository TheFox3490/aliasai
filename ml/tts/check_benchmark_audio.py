"""Offline ASR sanity check after ALL TTS timings; supports full >20s TTS WAV.

Does not change capture limits, synthesize speech, or score timbre/pronunciation.
"""
from pathlib import Path
import hashlib
import json
import os
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-benchmark-20261102'
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TOKENIZERS_PARALLELISM='false')
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def main():
    from faster_whisper import WhisperModel
    lock = json.loads((ROOT / 'ml/model-lock.json').read_text(encoding='utf-8'))
    model_dir = ROOT / '.models/faster-whisper-small'
    for name, entry in lock['files'].items():
        if sha(model_dir / name) != entry['sha256']:
            raise ValueError('ASR model changed')
    cases = json.loads((ROOT / 'ml/tts/benchmark-cases.json').read_text(encoding='utf-8'))['cases']
    samples = []
    for engine in ('native-cpu','vulkan-talker','vulkan-all','python'):
        for case in cases:
            identifier = ('python-' if engine == 'python' else 'run-' + engine + '-') + case['id']
            result = json.loads((FOLDER / (identifier + '.json')).read_text(encoding='utf-8'))
            if not result['valid'] or result['case']['text'] != case['text']:
                raise ValueError('Invalid TTS result')
            if case['id'] != 'short-repeat':
                samples.append(result)
    destination = FOLDER / 'asr-results.json'
    report = json.loads(destination.read_text(encoding='utf-8')) if destination.exists() else {'model':lock['repository'],'revision':lock['revision'],'options':{'language':'ru','beam_size':1,'best_of':1,'temperature':0.0,'condition_on_previous_text':False,'vad_filter':False,'initial_prompt':None,'prefix':None,'hotwords':None},'results':[],'note':'Full TTS WAV, including >20s, decoded offline by Whisper. App capture limits unchanged. ASR is not a pronunciation/timbre quality score.'}
    if report['revision'] != lock['revision']:
        raise ValueError('Saved ASR model differs')
    model = WhisperModel(str(model_dir),device='cpu',compute_type='int8',cpu_threads=8,num_workers=1,local_files_only=True)
    for sample in samples:
        wav = ROOT / sample['wav']['path']
        if sha(wav) != sample['wav']['sha256']:
            raise ValueError('TTS WAV changed')
        previous = next((item for item in report['results'] if item['id'] == sample['id']),None)
        if previous:
            if previous['sha256'] != sha(wav):
                raise ValueError('Saved ASR source changed')
            continue
        started = time.perf_counter()
        segments, info = model.transcribe(str(wav),**report['options'])
        text = ''.join(segment.text for segment in segments).strip()
        item = {'id':sample['id'],'sha256':sha(wav),'sourceText':sample['case']['text'],'recognizedText':text,'elapsedSeconds':time.perf_counter()-started}
        report['results'].append(item)
        destination.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(item,ensure_ascii=False),flush=True)


if __name__ == '__main__':
    watchdog = threading.Timer(600, lambda: os._exit(124))
    watchdog.daemon = True
    watchdog.start()
    try:
        main()
    finally:
        watchdog.cancel()

"""Recheck two degenerate greedy ASR transcripts without changing the TTS WAV."""
from pathlib import Path
import hashlib
import json
import os
import sys
import threading
import wave
import numpy as np
from faster_whisper import WhisperModel

ROOT=Path(__file__).resolve().parents[2]
FOLDER=ROOT/'audio-examples/qwen3-tts-benchmark-20261102'
os.environ.update(HF_HUB_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1')
sys.stdout.reconfigure(encoding='utf-8',line_buffering=True)


def main():
    destination=FOLDER/'asr-diagnostics.json'
    if destination.exists():raise FileExistsError(destination)
    model=WhisperModel(str(ROOT/'.models/faster-whisper-small'),device='cpu',compute_type='int8',cpu_threads=8,num_workers=1,local_files_only=True)
    results=[]
    for identifier in ('run-native-cpu-gaming','run-vulkan-talker-docker'):
        source=json.loads((FOLDER/(identifier+'.json')).read_text(encoding='utf-8'))
        path=ROOT/source['wav']['path']
        with path.open('rb') as stream:assert hashlib.file_digest(stream,'sha256').hexdigest()==source['wav']['sha256']
        options=dict(language='ru',beam_size=5,temperature=0.0,condition_on_previous_text=False,vad_filter=False,initial_prompt=None,hotwords=None)
        segments,_=model.transcribe(str(path),**options)
        beam=''.join(segment.text for segment in segments).strip()
        with wave.open(str(path),'rb') as stream:
            assert (stream.getframerate(),stream.getnchannels(),stream.getsampwidth())==(24000,1,2)
            audio=np.frombuffer(stream.readframes(stream.getnframes()),dtype='<i2').astype(np.float32)/32768
        # Independent 6s windows, no prior text or hints; 24k -> 16k linear resample.
        positions=np.arange(0,len(audio)-1,1.5)
        resampled=np.interp(positions,np.arange(len(audio)),audio).astype(np.float32)
        windows=[]
        for start in range(0,len(resampled),96000):
            segments,_=model.transcribe(resampled[start:start+96000],**options)
            windows.append({'startSeconds':start/16000,'recognizedText':''.join(segment.text for segment in segments).strip()})
        item={'id':identifier,'sha256':source['wav']['sha256'],'beam5':beam,'independentWindows':windows,'options':options,'note':'Diagnostic ASR only. Original WAV unchanged, no initial prompt/hotwords; not a pronunciation or timbre score.'}
        results.append(item)
        print(json.dumps(item,ensure_ascii=False),flush=True)
    destination.write_text(json.dumps({'results':results},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')


if __name__=='__main__':
    watchdog=threading.Timer(300,lambda:os._exit(124));watchdog.daemon=True;watchdog.start()
    try:main()
    finally:watchdog.cancel()

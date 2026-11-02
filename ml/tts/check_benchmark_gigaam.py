"""Independent GigaAM check of suspicious first 6s; original WAV unchanged."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys
import wave

ROOT=Path(__file__).resolve().parents[2]
FOLDER=ROOT/'audio-examples/qwen3-tts-benchmark-20261102'
sys.stdout.reconfigure(encoding='utf-8')


def sha(path):
    with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()


def main():
    output=FOLDER/'gigaam-diagnostics.json'
    if output.exists():raise FileExistsError(output)
    requests=[];sources=[]
    for identifier in ('run-native-cpu-gaming','run-vulkan-talker-docker'):
        result=json.loads((FOLDER/(identifier+'.json')).read_text(encoding='utf-8'))
        source=ROOT/result['wav']['path']
        assert sha(source)==result['wav']['sha256']
        crop=FOLDER/(identifier+'-prefix6s.wav')
        if crop.exists():raise FileExistsError(crop)
        with wave.open(str(source),'rb') as stream:
            params=stream.getparams();data=stream.readframes(6*stream.getframerate())
        with crop.open('xb') as target:
            with wave.open(target,'wb') as stream:stream.setparams(params);stream.writeframes(data)
        requests.append({'requestId':identifier,'audioPath':str(crop),'sha256':sha(crop),'threads':8})
        sources.append({'id':identifier,'sourceSha256':sha(source),'cropSha256':sha(crop),'rangeSeconds':[0,6]})
    command=[str(ROOT/'.venv/Scripts/python.exe'),str(ROOT/'ml/gigaam_worker.py'),'--model-dir',str(ROOT/'.models/gigaam-v3-ctc-int8'),'--lock-file',str(ROOT/'ml/gigaam-model-lock.json')]
    child=subprocess.run(command,input=''.join(json.dumps(request)+'\n' for request in requests),text=True,encoding='utf-8',capture_output=True,timeout=180,cwd=ROOT,creationflags=subprocess.CREATE_NO_WINDOW)
    messages=[json.loads(line) for line in child.stdout.splitlines() if line.strip()]
    results=[message for message in messages if message.get('type')=='result']
    report={'sources':sources,'exitCode':child.returncode,'results':results,'errors':[message for message in messages if message.get('type') in ('error','fatal')],'note':'First6s only, unchanged PCM samples, no text hints; independent GigaAM v3 CTC INT8. ASR times are outside the performance experiment.'}
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    for result in results:print(json.dumps({'id':result['requestId'],'text':result['text']},ensure_ascii=False))
    if child.returncode or len(results)!=2:raise RuntimeError(report['errors'])


if __name__=='__main__':main()

"""Post-benchmark independent GigaAM transcripts; no text hints or app changes."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[2]
FOLDER=ROOT/'audio-examples/silero-tts-v5_6-ru'
sys.stdout.reconfigure(encoding='utf-8')


def sha(path):
    with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()


def main():
    destination=FOLDER/'asr-results.json'
    if destination.exists():raise FileExistsError(destination)
    identifiers=[]
    for group,rate in [('bench',24),('adapted',48)]:
        identifiers += [f'{group}-eugene-{rate}k-t4-{case}' for case in ('short','docker','gaming','iphone')]
    identifiers += [f'listening-{speaker}-48k-t4-thermopaste' for speaker in ('eugene','aidar','baya','kseniya','xenia')]
    identifiers += ['listening-eugene-48k-t4-compass-full','listening-eugene-48k-t4-homographs']
    requests=[];sources=[]
    for identifier in identifiers:
        result=json.loads((FOLDER/(identifier+'.json')).read_text(encoding='utf-8'))
        if result['status']!='ok':continue
        path=ROOT/result['wav']['path']
        if sha(path)!=result['wav']['sha256']:raise ValueError('WAV changed')
        if result['wav']['durationSeconds']>20:raise ValueError('ASR worker limit reached; do not truncate TTS')
        requests.append({'requestId':identifier,'audioPath':str(path),'sha256':sha(path),'threads':8})
        sources.append({'id':identifier,'text':result['text'],'sha256':sha(path)})
    command=[str(ROOT/'.venv/Scripts/python.exe'),str(ROOT/'ml/gigaam_worker.py'),'--model-dir',str(ROOT/'.models/gigaam-v3-ctc-int8'),'--lock-file',str(ROOT/'ml/gigaam-model-lock.json')]
    child=subprocess.run(command,input=''.join(json.dumps(request)+'\n' for request in requests),text=True,encoding='utf-8',capture_output=True,timeout=300,cwd=ROOT,creationflags=subprocess.CREATE_NO_WINDOW)
    messages=[json.loads(line) for line in child.stdout.splitlines() if line.strip()]
    report={'sources':sources,'results':[message for message in messages if message.get('type')=='result'],
        'errors':[message for message in messages if message.get('type') in ('error','fatal')],
        'exitCode':child.returncode,'note':'Existing GigaAM v3 CTC INT8, no initial prompt/reference text. After all timings. Cannot score stress, timbre, or English pronunciation.'}
    destination.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    for result in report['results']:print(json.dumps({'id':result['requestId'],'text':result['text']},ensure_ascii=False))
    if child.returncode or len(report['results'])!=len(requests):raise RuntimeError(report['errors'])


if __name__=='__main__':main()

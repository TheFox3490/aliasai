"""Offline Silero speed/listening experiment on the frozen Qwen text cases."""
import argparse
import contextlib
import ctypes
import hashlib
import inspect
import json
import os
from pathlib import Path
import platform
import sys
import threading
import time
import wave
from importlib.metadata import version

BOOT = time.perf_counter()
ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/silero-tts-v5_6-ru'
sys.stdout.reconfigure(encoding='utf-8',line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1',CUDA_VISIBLE_DEVICES='',TOKENIZERS_PARALLELISM='false')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def memory():
    class Counters(ctypes.Structure):
        _fields_ = [('cb',ctypes.c_ulong),('faults',ctypes.c_ulong)] + [(name,ctypes.c_size_t) for name in ('peak','working','peak_paged','paged','peak_nonpaged','nonpaged','pagefile','peak_pagefile')]
    counters = Counters(); counters.cb = ctypes.sizeof(counters)
    if not ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1),ctypes.byref(counters),counters.cb):
        raise ctypes.WinError()
    return {'workingSetBytes':counters.working,'peakWorkingSetBytes':counters.peak}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--threads',type=int,choices=(4,8),default=8)
    parser.add_argument('--sample-rate',type=int,choices=(24000,48000),default=24000)
    parser.add_argument('--speaker',choices=('aidar','baya','kseniya','xenia','eugene'),default='eugene')
    parser.add_argument('--case', nargs='+', help='Run selected frozen cases')
    parser.add_argument('--cases-file', help='Explicit immutable comparison case file')
    parser.add_argument('--group',choices=('bench','voices','listening','adapted','gemma-full','deepseek-full','rules-ab'),default='bench')
    args = parser.parse_args()
    if args.group in ('gemma-full', 'deepseek-full', 'rules-ab') and not args.cases_file:
        parser.error(f'--group {args.group} requires --cases-file')
    FOLDER.mkdir(parents=True,exist_ok=True)
    lock_file = ROOT / 'ml/silero-tts/model-lock.json'
    lock = json.loads(lock_file.read_text(encoding='utf-8'))
    model_dir = ROOT / lock['directory']
    for name,entry in lock['files'].items():
        path = model_dir/name
        if path.stat().st_size != entry['bytes'] or sha(path) != entry['sha256']:
            raise ValueError('Pinned Silero asset changed: '+name)
    cases_file = ROOT/'ml/tts/benchmark-cases.json' if args.group in ('bench','voices') else ROOT/'ml/silero-tts'/('listening-cases.json' if args.group=='listening' else 'pronunciation-cases.json')
    if args.cases_file:
        cases_file = (ROOT / args.cases_file).resolve()
        assert cases_file.is_relative_to(ROOT)
    config = json.loads(cases_file.read_text(encoding='utf-8'))
    cases = [case for case in config['cases'] if not args.case or case['id'] in args.case]
    if args.group == 'voices':
        cases = [case for case in cases if case['id']!='short-repeat']
    if not cases:
        parser.error('Unknown case')
    prefix = f'{args.group}-{args.speaker}-{args.sample_rate//1000}k-t{args.threads}'
    pending = []
    for case in cases:
        identifier = prefix+'-'+case['id']
        output = FOLDER/(identifier+'.json')
        if output.exists():
            previous = json.loads(output.read_text(encoding='utf-8'))
            if previous['text'] != case['text'] or previous['modelLockSha256'] != sha(lock_file):
                raise ValueError('Saved experiment parameters changed')
            if previous['status']=='ok' and sha(ROOT/previous['wav']['path'])!=previous['wav']['sha256']:
                raise ValueError('Saved WAV changed')
            print('RESUME '+identifier,flush=True)
            continue
        if (FOLDER/(identifier+'.wav')).exists():
            raise FileExistsError(identifier)
        pending.append((case,identifier))
    if not pending:
        return
    with contextlib.redirect_stdout(sys.stderr):
        import torch
        import numpy as np
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    torch.manual_seed(42)
    import_seconds = time.perf_counter()-BOOT
    started = time.perf_counter()
    with contextlib.redirect_stdout(sys.stderr):
        model = torch.package.PackageImporter(str(model_dir/'v5_6_ru.pt')).load_pickle('tts_models','model')
        model.to(torch.device('cpu'))
    load_seconds = time.perf_counter()-started
    if args.speaker not in model.speakers:
        raise ValueError('Pinned package does not have the requested voice')
    input_policy = {
        'adapted': 'Explicit manual Cyrillic name substitutions, see rawText and mapping; not the original benchmark.',
        'gemma-full': 'Exact Gemma full-normalization output from the case file. Official model-internal defaults apply.',
        'deepseek-full': 'Exact DeepSeek full-normalization output from the case file. Official model-internal defaults apply.',
        'rules-ab': 'Exact raw or rule-normalized text in the A/B case file. Official model-internal defaults apply.',
    }.get(args.group, 'Exact frozen text, no transliteration/SSML/pitch changes. Official model-internal normalization defaults apply.')
    environment = {'python':platform.python_version(),'platform':platform.platform(),'torch':torch.__version__,
        'numpy':version('numpy'),'device':'cpu','threads':args.threads,'interopThreads':1,
        'speakers':list(model.speakers),'applyTtsSignature':str(inspect.signature(model.apply_tts)),
        'runtimeLockSha256':sha(ROOT/'ml/silero-tts/uv.lock'),
        'precision':'Official package as distributed, no manual dtype conversion or additional quantization'}
    for index,(case,identifier) in enumerate(pending):
        text = case['text']
        if text != text.strip() or '\r' in text:
            raise ValueError('Unexpected whitespace/CR in frozen text')
        report = {'id':identifier,'group':args.group,'modelId':lock['modelId'],'speaker':args.speaker,'sampleRate':args.sample_rate,
            'text':text,'case':case,'textUtf8Sha256':hashlib.sha256(text.encode()).hexdigest(),'seed':42,
            'threads':args.threads,'environment':environment,'coldModel':index==0,
            'importAndVerifySeconds':import_seconds if index==0 else 0,'modelLoadSeconds':load_seconds if index==0 else 0,
            'modelLockSha256':sha(lock_file),'casesSha256':sha(cases_file),'scriptSha256':sha(Path(__file__)),
            'inputPolicy':input_policy,
            'completenessPolicy':'Synchronous apply_tts returned a complete waveform; no imposed token/time truncation. Silero does not expose Qwen codec EOS, so it is not claimed here.'}
        print('START '+identifier,flush=True)
        torch.manual_seed(42)
        started = time.perf_counter()
        try:
            with torch.inference_mode(),contextlib.redirect_stdout(sys.stderr):
                audio = model.apply_tts(text=text,speaker=args.speaker,sample_rate=args.sample_rate)
            synthesis = time.perf_counter()-started
            data = audio.detach().cpu().float().numpy()
            if data.ndim!=1 or not len(data) or not np.isfinite(data).all():
                raise ValueError('Invalid waveform')
            duration = len(data)/args.sample_rate
            rms = float(np.sqrt(np.mean(data.astype(np.float64)**2)))
            peak = float(np.max(np.abs(data)))
            if not 0.5 < duration < 80 or rms < 1e-5:
                raise ValueError('Empty/too long waveform')
            pcm = (np.clip(data,-1,1)*32767).astype('<i2')
            wav_path = FOLDER/(identifier+'.wav')
            save_start = time.perf_counter()
            with wav_path.open('xb') as target:
                with wave.open(target,'wb') as writer:
                    writer.setnchannels(1);writer.setsampwidth(2);writer.setframerate(args.sample_rate);writer.writeframes(pcm.tobytes())
            save_seconds = time.perf_counter()-save_start
            with wave.open(str(wav_path),'rb') as reader:
                assert reader.getnframes()==len(data) and reader.getframerate()==args.sample_rate
            report.update(status='ok',synthesisSeconds=synthesis,saveSeconds=save_seconds,
                readyToWavSeconds=(import_seconds+load_seconds if index==0 else 0)+synthesis+save_seconds,
                realTimeFactor=synthesis/duration,memory=memory(),
                wav={'path':str(wav_path.relative_to(ROOT)),'sha256':sha(wav_path),'samples':len(data),'durationSeconds':duration,'rms':rms,'peak':peak,'clippedSampleFraction':float(np.mean(np.abs(data)>1))})
        except Exception as error:
            report.update(status='error',error=repr(error),elapsedSeconds=time.perf_counter()-started,memory=memory())
        (FOLDER/(identifier+'.txt')).write_bytes(text.encode('utf-8'))
        with (FOLDER/(identifier+'.json')).open('x',encoding='utf-8') as stream:
            json.dump(report,stream,ensure_ascii=False,indent=2);stream.write('\n')
        print(json.dumps({key:report.get(key) for key in ('id','status','synthesisSeconds','realTimeFactor','error')},ensure_ascii=False),flush=True)


if __name__=='__main__':
    watchdog=threading.Timer(600,lambda:os._exit(124));watchdog.daemon=True;watchdog.start()
    try:
        main()
    finally:
        watchdog.cancel()

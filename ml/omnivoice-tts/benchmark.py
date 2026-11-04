"""Official OmniVoice CPU inference with frozen texts and full provenance."""
import argparse
import contextlib
import ctypes
from dataclasses import asdict
import hashlib
from importlib.metadata import version
import json
import os
from pathlib import Path
import platform
import random
import sys
import threading
import time
import wave

BOOT = time.perf_counter()
ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/omnivoice-cpu'
LOCK = ROOT / 'ml/omnivoice-tts/model-lock.json'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TOKENIZERS_PARALLELISM='false', CUDA_VISIBLE_DEVICES='')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def memory():
    class Counters(ctypes.Structure):
        _fields_ = [('cb', ctypes.c_ulong), ('faults', ctypes.c_ulong)] + [
            (name, ctypes.c_size_t) for name in ('peak', 'working', 'peak_paged', 'paged',
                                              'peak_nonpaged', 'nonpaged', 'pagefile', 'peak_pagefile')]
    item = Counters(); item.cb = ctypes.sizeof(item)
    if not ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1), ctypes.byref(item), item.cb):
        raise ctypes.WinError()
    return {'workingSetBytes': item.working, 'peakWorkingSetBytes': item.peak}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--threads', type=int, choices=(1, 2, 4, 8), default=4)
    parser.add_argument('--steps', type=int, choices=(8, 16, 32), default=32)
    parser.add_argument('--group', choices=('bench', 'listening', 'normalized', 'auto', 'fast'), default='bench')
    parser.add_argument('--case', nargs='+')
    parser.add_argument('--cases-file', help='Explicit immutable comparison case file')
    args = parser.parse_args()
    FOLDER.mkdir(parents=True, exist_ok=True)
    lock = json.loads(LOCK.read_text(encoding='utf-8'))
    source = ROOT / lock['sourceDirectory']
    for name, item in lock['sourceFiles'].items():
        if sha(source / name) != item['sha256']:
            raise ValueError('Source differs: ' + name)
    for name, item in lock['files'].items():
        path = ROOT / lock['directory'] / name
        if path.stat().st_size != item['bytes'] or sha(path) != item['sha256']:
            raise ValueError('Model differs: ' + name)
    reference = lock['reference']
    if sha(ROOT / reference['path']) != reference['sha256']:
        raise ValueError('Synthetic reference differs')
    files = [ROOT / 'ml/tts/benchmark-cases.json'] if args.group in ('bench', 'fast') else [
        ROOT / 'ml/silero-tts/listening-cases.json', ROOT / 'ml/moss-tts/listening-cases.json']
    if args.cases_file:
        files = [(ROOT / args.cases_file).resolve()]
        assert files[0].is_relative_to(ROOT)
    cases = [case for file in files for case in json.loads(file.read_text(encoding='utf-8'))['cases']]
    if args.group == 'normalized':
        cases = [case for case in cases if case['id'] in ('numbers', 'date-time', 'hardware')]
    if args.case:
        cases = [case for case in cases if case['id'] in args.case]
    if not cases:
        parser.error('Unknown cases')
    parameters = {'device': 'cpu', 'dtype': 'float32', 'language': 'ru', 'seed': 42,
                  'threads': args.threads, 'interopThreads': 1, 'steps': args.steps,
                  'normalizeText': args.group == 'normalized',
                  'voiceMode': 'auto' if args.group == 'auto' else 'synthetic-qwen-russian-reference',
                  'attention': 'sdpa'}
    pending = []
    for case in cases:
        identifier = f'{args.group}-t{args.threads}-n{args.steps}-{case["id"]}'
        path = FOLDER / (identifier + '.json')
        if path.exists():
            row = json.loads(path.read_text(encoding='utf-8'))
            if row['parameters'] != parameters or row['case'] != case or row['modelLockSha256'] != sha(LOCK):
                raise ValueError('Saved case differs: ' + identifier)
            if row['status'] == 'ok' and sha(ROOT / row['wav']['path']) != row['wav']['sha256']:
                raise ValueError('Saved WAV changed')
            print('RESUME ' + identifier)
            continue
        if (FOLDER / (identifier + '.wav')).exists():
            raise FileExistsError('Orphan WAV: ' + identifier)
        pending.append((identifier, case))
    if not pending:
        return
    sys.path.insert(0, str(source))
    with contextlib.redirect_stdout(sys.stderr):
        import numpy as np
        import torch
        import soundfile as sf
        from omnivoice import OmniVoice, OmniVoiceGenerationConfig
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    started = time.perf_counter()
    with contextlib.redirect_stdout(sys.stderr), torch.inference_mode():
        model = OmniVoice.from_pretrained(str(ROOT / lock['directory']), device_map='cpu', dtype=torch.float32,
                                          attn_implementation='sdpa', local_files_only=True, load_asr=False)
        model.eval()
    load_seconds = time.perf_counter() - started
    if model._asr_pipe is not None:
        raise ValueError('Unexpected automatic ASR model')
    config = OmniVoiceGenerationConfig(num_step=args.steps)
    environment = {'python': platform.python_version(), 'platform': platform.platform(),
                   'packages': {name: version(name) for name in ('torch', 'torchaudio', 'transformers', 'accelerate', 'numpy', 'soundfile', 'num2words', 'huggingface-hub')},
                   'modelDevice': str(model.device), 'modelDtype': str(model.dtype),
                   'codecDevice': str(model.audio_tokenizer.device), 'codecDtype': str(model.audio_tokenizer.dtype),
                   'sampleRate': model.sampling_rate, 'modelLoadSeconds': load_seconds,
                   'importVerifyAndLoadSeconds': time.perf_counter() - BOOT,
                   'runtimeLockSha256': sha(ROOT / 'ml/omnivoice-tts/uv.lock'),
                   'generationConfig': asdict(config)}
    prompt = None
    prompt_seconds = None
    state = {}
    original_iterative = model._generate_iterative
    original_decode = model.audio_tokenizer.decode
    def before_forward(_module, _args):
        state['forwardCalls'] += 1
    handle = model.register_forward_pre_hook(before_forward)
    def traced_iterative(task, gen_config):
        before = state['forwardCalls']
        generated = original_iterative(task, gen_config)
        remaining = [int((tokens == model.config.audio_mask_id).sum()) for tokens in generated]
        state['iterativeCalls'].append({'texts': task.texts, 'languages': task.langs,
            'targetFrames': task.target_lens, 'generatedFrames': [int(tokens.shape[-1]) for tokens in generated],
            'remainingMasks': remaining, 'forwardSteps': state['forwardCalls'] - before,
            'scheduledSteps': gen_config.num_step})
        if any(remaining) or state['forwardCalls'] - before != gen_config.num_step:
            raise ValueError('Incomplete iterative generation')
        return generated
    def traced_decode(*a, **kw):
        decoded = original_decode(*a, **kw)
        state['decodedBlocks'].append({'atSeconds': time.perf_counter() - state['start'],
                                        'samples': int(decoded.audio_values.shape[-1])})
        return decoded
    model._generate_iterative = traced_iterative
    model.audio_tokenizer.decode = traced_decode
    for index, (identifier, case) in enumerate(pending):
        print('START ' + identifier, flush=True)
        state = {'start': time.perf_counter(), 'forwardCalls': 0, 'iterativeCalls': [], 'decodedBlocks': []}
        report = {'id': identifier, 'group': args.group, 'case': case, 'text': case['text'], 'parameters': parameters,
                  'modelLockSha256': sha(LOCK), 'scriptSha256': sha(Path(__file__)), 'coldModel': index == 0,
                  'casesSha256': {p.relative_to(ROOT).as_posix(): sha(p) for p in files},
                  'environment': environment, 'reference': reference if args.group != 'auto' else None,
                  'inputPolicy': 'Exact original text passed to official generate. Optional built-in number normalization is separately labelled; no LLM calls or manual substitutions.'}
        try:
            random.seed(42); np.random.seed(42); torch.manual_seed(42)
            with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
                if args.group != 'auto' and prompt is None:
                    started = time.perf_counter()
                    prompt = model.create_voice_clone_prompt(str(ROOT / reference['path']), ref_text=reference['text'])
                    prompt_seconds = time.perf_counter() - started
                    if model._asr_pipe is not None:
                        raise ValueError('Unexpected ASR download')
                report['referenceEncodeSecondsThisRequest'] = prompt_seconds if index == 0 and prompt is not None else 0
                audio = model.generate(text=case['text'], language='ru', voice_clone_prompt=prompt,
                                       generation_config=config, normalize_text=args.group == 'normalized')
            synthesis_seconds = time.perf_counter() - state['start']
            if len(audio) != 1:
                raise ValueError('Expected one audio result')
            waveform = np.asarray(audio[0], dtype=np.float32)
            duration = len(waveform) / model.sampling_rate
            rms = float(np.sqrt(np.mean(waveform.astype(np.float64) ** 2)))
            if waveform.ndim != 1 or not np.isfinite(waveform).all() or not 0.2 < duration < 120 or rms < 1e-5:
                raise ValueError('Invalid/silent waveform')
            path = FOLDER / (identifier + '.wav')
            saving = time.perf_counter()
            with path.open('xb') as target:
                sf.write(target, waveform, model.sampling_rate, format='WAV', subtype='PCM_16')
            save_seconds = time.perf_counter() - saving
            with wave.open(str(path), 'rb') as reader:
                if (reader.getnchannels(), reader.getsampwidth(), reader.getnframes()) != (1, 2, len(waveform)):
                    raise ValueError('Invalid PCM WAV')
            report.update(status='ok', synthesisSeconds=synthesis_seconds, saveSeconds=save_seconds,
                realTimeFactor=synthesis_seconds / duration,
                readyToWavSeconds=synthesis_seconds + save_seconds + (environment['importVerifyAndLoadSeconds'] if index == 0 else 0),
                firstDecodedAudioSeconds=state['decodedBlocks'][0]['atSeconds'], decodedBlocks=state['decodedBlocks'],
                iterativeCalls=state['iterativeCalls'], finishReason='all_scheduled_diffusion_steps_completed',
                completenessCaveat='Output duration is estimated, not EOS-terminated. Completing all diffusion steps does not prove every word was spoken.',
                memory=memory(), wav={'path': path.relative_to(ROOT).as_posix(), 'sha256': sha(path),
                    'sampleRate': model.sampling_rate, 'samples': len(waveform), 'durationSeconds': duration,
                    'rms': rms, 'peak': float(np.max(np.abs(waveform))),
                    'clippedSampleFraction': float(np.mean(np.abs(waveform) > 1))})
        except Exception as error:
            report.update(status='error', error=repr(error), elapsedSeconds=time.perf_counter() - state['start'],
                          iterativeCalls=state['iterativeCalls'], decodedBlocks=state['decodedBlocks'], memory=memory())
        with (FOLDER / (identifier + '.json')).open('x', encoding='utf-8') as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2); stream.write('\n')
        (FOLDER / (identifier + '.txt')).write_bytes(case['text'].encode('utf-8'))
        print(json.dumps({k: report.get(k) for k in ('id', 'status', 'synthesisSeconds', 'realTimeFactor', 'firstDecodedAudioSeconds', 'error')}, ensure_ascii=False))
        if report['status'] != 'ok':
            raise RuntimeError(report['error'])
    handle.remove()


if __name__ == '__main__':
    watchdog = threading.Timer(1800, lambda: os._exit(124)); watchdog.daemon = True; watchdog.start()
    try:
        main()
    finally:
        watchdog.cancel()

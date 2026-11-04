"""Resident official ONNX CPU runtime, unchanged text and decoded-block timing."""
import argparse
import contextlib
import ctypes
import hashlib
from importlib.metadata import version
import json
import os
from pathlib import Path
import platform
import sys
import threading
import time
import wave

BOOT = time.perf_counter()
ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/moss-tts-nano-onnx'
LOCK = ROOT / 'ml/moss-tts/model-lock.json'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', CUDA_VISIBLE_DEVICES='')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def memory():
    class Counters(ctypes.Structure):
        _fields_ = [('cb', ctypes.c_ulong), ('faults', ctypes.c_ulong)] + [
            (name, ctypes.c_size_t) for name in ('peak', 'working', 'peak_paged', 'paged',
                                              'peak_nonpaged', 'nonpaged', 'pagefile', 'peak_pagefile')]
    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    if not ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1), ctypes.byref(counters), counters.cb):
        raise ctypes.WinError()
    return {'workingSetBytes': counters.working, 'peakWorkingSetBytes': counters.peak}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--threads', type=int, choices=(1, 2, 4, 8), default=4)
    parser.add_argument('--voice', default='Ava', help='Official preset, or qwen-reference for a synthetic Russian reference')
    parser.add_argument('--group', choices=('bench', 'listening', 'cleanup'), default='bench')
    parser.add_argument('--case', nargs='+')
    parser.add_argument('--cases-file', help='Explicit immutable comparison case file')
    parser.add_argument('--streaming', type=int, choices=(0, 1), default=1)
    args = parser.parse_args()
    FOLDER.mkdir(parents=True, exist_ok=True)
    lock = json.loads(LOCK.read_text(encoding='utf-8'))
    source = ROOT / lock['sourceDirectory']
    for name, entry in lock['sourceFiles'].items():
        if sha(source / name) != entry['sha256']:
            raise ValueError('Source changed: ' + name)
    for model in lock['models']:
        for name, entry in model['files'].items():
            path = ROOT / model['directory'] / name
            if path.stat().st_size != entry['bytes'] or sha(path) != entry['sha256']:
                raise ValueError('Model changed: ' + name)
    cases_files = [ROOT / 'ml/tts/benchmark-cases.json'] if args.group == 'bench' else [
        ROOT / 'ml/silero-tts/listening-cases.json', ROOT / 'ml/moss-tts/listening-cases.json']
    if args.cases_file:
        cases_files = [(ROOT / args.cases_file).resolve()]
        assert cases_files[0].is_relative_to(ROOT)
    cases = [item for file in cases_files for item in json.loads(file.read_text(encoding='utf-8'))['cases']]
    if args.case:
        cases = [item for item in cases if item['id'] in args.case]
    if not cases:
        parser.error('Unknown case')
    parameters = {'voice': args.voice, 'threads': args.threads, 'streaming': bool(args.streaming),
                  'sampleMode': 'fixed', 'seed': 42, 'maxNewFramesPerChunk': 375,
                  'voiceCloneMaxTextTokens': 75, 'enableWeText': False,
                  'enableRobustCleanup': args.group == 'cleanup'}
    pending = []
    for case in cases:
        identifier = f'{args.group}-{args.voice.lower()}-t{args.threads}-s{args.streaming}-{case["id"]}'
        target = FOLDER / (identifier + '.json')
        if target.exists():
            previous = json.loads(target.read_text(encoding='utf-8'))
            if previous['parameters'] != parameters or previous['modelLockSha256'] != sha(LOCK) or previous['case'] != case:
                raise ValueError('Saved case/parameters changed: ' + identifier)
            if previous['status'] == 'ok' and sha(ROOT / previous['wav']['path']) != previous['wav']['sha256']:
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
        import onnxruntime as ort
        import torch
        import torchaudio
        from onnx_tts_runtime import OnnxTtsRuntime
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    load_started = time.perf_counter()
    runtime = OnnxTtsRuntime(model_dir=ROOT / lock['directory'], thread_count=args.threads,
                             max_new_frames=375, sample_mode='fixed', execution_provider='cpu', output_dir=FOLDER)
    load_seconds = time.perf_counter() - load_started
    environment = {'python': platform.python_version(), 'platform': platform.platform(),
                   'packages': {name: version(name) for name in ('numpy', 'onnxruntime', 'sentencepiece', 'torch', 'torchaudio')},
                   'providers': {name: session.get_providers() for name, session in runtime.sessions.items()},
                   'modelLoadSeconds': load_seconds, 'importVerifyAndLoadSeconds': time.perf_counter() - BOOT,
                   'runtimeLockSha256': sha(ROOT / 'ml/moss-tts/uv.lock'),
                   'builtinVoices': [{k: v for k, v in item.items() if k != 'prompt_audio_codes'} for item in runtime.list_builtin_voices()],
                   'generationDefaults': dict(runtime.manifest['generation_defaults'])}
    if args.voice != 'qwen-reference' and args.voice not in [voice['voice'] for voice in runtime.list_builtin_voices()]:
        raise ValueError('Unknown official voice: ' + args.voice)
    reference = None
    reference_cache = None
    if args.voice == 'qwen-reference':
        ref_result = json.loads((ROOT / 'audio-examples/qwen3-tts-benchmark-20261102/python-short.json').read_text(encoding='utf-8'))
        ref_path = ROOT / ref_result['wav']['path']
        if sha(ref_path) != ref_result['wav']['sha256']:
            raise ValueError('Synthetic reference changed')
        reference = {'path': ref_path.relative_to(ROOT).as_posix(), 'sha256': sha(ref_path),
                     'source': 'Existing synthetic Qwen Aiden Russian short; not a human voice recording.'}
        # torchaudio 2.10 load requires torchcodec on Windows. Read our verified
        # PCM16 WAV with stdlib, keeping official resampling/channel handling.
        def load_reference(path):
            with wave.open(str(path), 'rb') as reader:
                if reader.getsampwidth() != 2:
                    raise ValueError('Expected PCM16 reference')
                channels = reader.getnchannels()
                rate = reader.getframerate()
                data = np.frombuffer(reader.readframes(reader.getnframes()), dtype='<i2').astype(np.float32) / 32768
            tensor = torch.from_numpy(data.reshape(-1, channels).T.copy())
            target_rate = int(runtime.codec_meta['codec_config']['sample_rate'])
            target_channels = int(runtime.codec_meta['codec_config']['channels'])
            if rate != target_rate:
                tensor = torchaudio.functional.resample(tensor, rate, target_rate)
            if channels == 1 and target_channels > 1:
                tensor = tensor.repeat(target_channels, 1)
            if tensor.shape[0] != target_channels:
                raise ValueError('Unexpected reference channels')
            return tensor.unsqueeze(0).numpy().astype(np.float32, copy=False)
        runtime._load_reference_audio = load_reference
        original_resolve = runtime.resolve_prompt_audio_codes
        def resolve_reference(*, voice, prompt_audio_path):
            nonlocal reference_cache
            if reference_cache is None:
                started = time.perf_counter()
                reference_cache = runtime.encode_reference_audio(ref_path)
                reference['encodeSeconds'] = time.perf_counter() - started
                reference['frames'] = len(reference_cache)
            return reference_cache
        runtime.resolve_prompt_audio_codes = resolve_reference

    original_decode = runtime.codec_streaming_session.run_frames
    original_frame = runtime.run_local_fixed_sampled_frame
    state = {}
    def traced_decode(frames):
        decoded = original_decode(frames)
        if decoded is not None and int(decoded[1]) > 0:
            at = time.perf_counter() - state['start']
            audio = decoded[0][0, :, :int(decoded[1])]
            item = {'atSeconds': at, 'samples': int(decoded[1]),
                    'peak': float(np.max(np.abs(audio)))}
            state['blocks'].append(item)
        return decoded
    def traced_frame(*a, **kw):
        result = original_frame(*a, **kw)
        if not result[0]:
            state['normalStops'] += 1
        return result
    runtime.codec_streaming_session.run_frames = traced_decode
    runtime.run_local_fixed_sampled_frame = traced_frame
    for index, (identifier, case) in enumerate(pending):
        text = case['text']
        if text != text.strip() or '\r' in text:
            raise ValueError('Unexpected source whitespace')
        print('START ' + identifier, flush=True)
        state = {'start': time.perf_counter(), 'blocks': [], 'normalStops': 0}
        report = {'id': identifier, 'group': args.group, 'case': case, 'text': text,
                  'textUtf8Sha256': hashlib.sha256(text.encode()).hexdigest(), 'parameters': parameters,
                  'modelLockSha256': sha(LOCK), 'scriptSha256': sha(Path(__file__)),
                  'casesSha256': {p.relative_to(ROOT).as_posix(): sha(p) for p in cases_files},
                  'coldModel': index == 0, 'environment': environment,
                  'inputPolicy': 'Original text; no manual name/number substitutions or LLM preparation. WeText disabled (its language router only handles en/zh). Robust cleanup separately labelled.'}
        output = FOLDER / (identifier + '.wav')
        try:
            with contextlib.redirect_stdout(sys.stderr):
                result = runtime.synthesize(text=text, voice=args.voice if reference is None else None,
                    output_audio_path=output, sample_mode='fixed', do_sample=True,
                    streaming=bool(args.streaming), max_new_frames=375, voice_clone_max_text_tokens=75,
                    enable_wetext=False, enable_normalize_tts_text=args.group == 'cleanup', seed=42)
            elapsed = time.perf_counter() - state['start']
            waveform = np.asarray(result['waveform'])
            frames = [len(chunk['generated_frames']) for chunk in result['chunk_results']]
            complete = state['normalStops'] == len(frames) and all(0 < count < 375 for count in frames)
            with wave.open(str(output), 'rb') as reader:
                rate, channels, samples = reader.getframerate(), reader.getnchannels(), reader.getnframes()
                if reader.getsampwidth() != 2 or samples != waveform.shape[0]:
                    raise ValueError('Invalid saved PCM WAV')
            duration = samples / rate
            if not complete or not np.isfinite(waveform).all() or not 0.2 < duration < 120:
                raise ValueError('Incomplete or invalid audio: frames=' + repr(frames))
            rms = float(np.sqrt(np.mean(waveform.astype(np.float64) ** 2)))
            if rms < 1e-5:
                raise ValueError('Silent waveform')
            report.update(status='ok', synthesisAndSaveSeconds=elapsed, realTimeFactor=elapsed / duration,
                readyToWavSeconds=elapsed + (environment['importVerifyAndLoadSeconds'] if index == 0 else 0),
                firstPcmBlockSeconds=state['blocks'][0]['atSeconds'] if state['blocks'] else None,
                firstNonSilentBlockSeconds=next((item['atSeconds'] for item in state['blocks'] if item['peak'] > 0.001), None),
                blocks=state['blocks'], textChunks=result['text_chunks'], preparedTexts=result['prepared_texts'],
                framesPerChunk=frames, normalStops=state['normalStops'], finishReason='model_stop',
                reference=reference, memory=memory(),
                wav={'path': output.relative_to(ROOT).as_posix(), 'sha256': sha(output), 'durationSeconds': duration,
                     'samples': samples, 'sampleRate': rate, 'channels': channels, 'rms': rms,
                     'peak': float(np.max(np.abs(waveform))), 'clippedSampleFraction': float(np.mean(np.abs(waveform) > 1))})
        except Exception as error:
            report.update(status='error', error=repr(error), elapsedSeconds=time.perf_counter() - state['start'],
                          normalStops=state['normalStops'], blocks=state['blocks'], memory=memory())
            # Preserve failed/partial artifacts for diagnostics; never present as successful samples.
            if output.exists():
                report['diagnosticPartialWav'] = {'path': output.relative_to(ROOT).as_posix(), 'sha256': sha(output)}
        with (FOLDER / (identifier + '.json')).open('x', encoding='utf-8') as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
        with (FOLDER / (identifier + '.txt')).open('x', encoding='utf-8') as stream:
            stream.write(text)
        print(json.dumps({k: report.get(k) for k in ('id', 'status', 'synthesisAndSaveSeconds', 'realTimeFactor', 'firstPcmBlockSeconds', 'error')}, ensure_ascii=False))
        if report['status'] != 'ok':
            raise RuntimeError(report['error'])


if __name__ == '__main__':
    watchdog = threading.Timer(1200, lambda: os._exit(124))
    watchdog.daemon = True
    watchdog.start()
    try:
        main()
    finally:
        watchdog.cancel()

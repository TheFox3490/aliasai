"""Unmodified pinned official CPU implementation: bounded quality controls."""
import argparse
import json
import os
from pathlib import Path
import sys
import time
import wave
from prepare import ROOT, HERE, sha

sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'
os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
FOLDER = ROOT / 'audio-examples/voxcpm2-local'

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', nargs='+', default=['short', 'hardware', 'numbers'])
    args = parser.parse_args()
    load = lambda p: json.loads(p.read_text(encoding='utf-8'))
    source = load(HERE / 'source-lock.json')
    model_lock = load(HERE / 'model-lock.json')
    for name, digest in source['files'].items():
        assert sha(ROOT / source['directory'] / name) == digest
    for name, item in model_lock['files'].items():
        assert sha(ROOT / model_lock['directory'] / name) == item['sha256']
    reference = model_lock['reference']
    assert sha(ROOT / reference['path']) == reference['sha256']
    cases = load(HERE / 'cases.json')['cases']
    assert set(args.case) <= {c['id'] for c in cases}
    pending = []
    for c in cases:
        if c['id'] not in args.case:
            continue
        target = FOLDER / ('python-cpu-s42-' + c['id'] + '.json')
        if target.exists():
            saved = load(target)
            assert saved['case'] == c and saved['sourceLockSha256'] == sha(HERE / 'source-lock.json')
            assert saved['modelLockSha256'] == sha(HERE / 'model-lock.json') and saved['runtimeLockSha256'] == sha(HERE / 'uv.lock')
            assert sha(ROOT / saved['wav']['path']) == saved['wav']['sha256']
            print('RESUME ' + saved['id'])
        else:
            assert not target.with_suffix('.wav').exists(), 'Unindexed WAV must be recovered, not overwritten'
            pending.append(c)
    if not pending:
        return
    start = time.perf_counter()
    sys.path.insert(0, str(ROOT / source['directory'] / 'src'))
    import numpy as np
    import torch
    import soundfile as sf
    import transformers
    from voxcpm import VoxCPM
    torch.set_num_threads(8)
    torch.set_num_interop_threads(1)
    lifecycle = {'importsSeconds': time.perf_counter() - start}
    # Upstream keeps BF16 on CPU (only MPS falls back). A separate config view
    # makes this control explicitly FP32 without patching source/original files.
    view = ROOT / '.models/voxcpm2-cpu-fp32'
    view.mkdir(exist_ok=True)
    original_folder = ROOT / model_lock['directory']
    config = load(original_folder / 'config.json')
    assert config['dtype'] == 'bfloat16'
    config['dtype'] = 'float32'
    view_config = view / 'config.json'
    if view_config.exists():
        assert load(view_config) == config
    else:
        view_config.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    view_files = {}
    for name in list(model_lock['files']) + ['audiovae.safetensors']:
        if name == 'config.json':
            continue
        source_file, target = original_folder / name, view / name
        if not target.exists():
            os.link(source_file, target)
        assert sha(target) == sha(source_file)
        view_files[name] = sha(target)
    view_lock = {'directory': view.relative_to(ROOT).as_posix(), 'sourceModelLockSha256': sha(HERE / 'model-lock.json'),
                 'configSha256': sha(view_config), 'configOverride': {'dtype': 'float32'}, 'files': view_files,
                 'note': 'Read-only usage of byte-identical hardlinks; only config.json is a separate file. Original checkpoint and upstream source unchanged.'}
    view_lock_path = HERE / 'cpu-view-lock.json'
    if view_lock_path.exists():
        assert load(view_lock_path) == view_lock
    view_lock_path.write_text(json.dumps(view_lock, indent=2) + '\n', encoding='utf-8')
    start = time.perf_counter()
    model = VoxCPM.from_pretrained(str(view), device='cpu',
                                  load_denoiser=False, optimize=False, local_files_only=True)
    lifecycle['modelLoadSeconds'] = time.perf_counter() - start
    environment = {'torch': torch.__version__, 'transformers': transformers.__version__, 'device': str(model.tts_model.device),
                   'dtype': model.tts_model.config.dtype, 'threads': 8, 'interopThreads': 1, 'compile': False,
                   'denoiser': False, 'minimalInferenceDependencies': True}
    assert environment['device'] == 'cpu' and environment['dtype'] == 'float32'
    lifecycle_path = FOLDER / ('official-lifecycle-' + str(time.time_ns()) + '.json')
    with lifecycle_path.open('x', encoding='utf-8') as stream:
        json.dump({'timings': lifecycle, 'environment': environment, 'cpuView': view_lock}, stream, indent=2)
    stops, attempts = [], []
    def on_stop(module, inputs, output):
        stops.append(int(output.detach().argmax(dim=-1)[0].cpu().item()))
    handle = model.tts_model.stop_head.register_forward_hook(on_stop)
    original = model.tts_model._inference
    def observed(*a, **kw):
        beginning = len(stops)
        generator = original(*a, **kw)
        try:
            yield from generator
        finally:
            generator.close()
            classes = stops[beginning:]
            attempts.append({'patches': len(classes), 'lastStopClass': classes[-1] if classes else None,
                             'minLen': kw['min_len'], 'maxLen': kw['max_len'],
                             'finishReason': 'stop_classifier' if classes and len(classes)-1 > kw['min_len'] and classes[-1] == 1 else 'length_or_unknown'})
    model.tts_model._inference = observed
    for case in pending:
        identifier = 'python-cpu-s42-' + case['id']
        attempts.clear(); stops.clear()
        print('START ' + identifier)
        start = time.perf_counter()
        audio = model.generate(text=case['text'], reference_wav_path=str(ROOT / reference['path']),
                               cfg_value=2.0, inference_timesteps=10, min_len=2, max_len=4096,
                               normalize=False, denoise=False, retry_badcase=True, seed=42)
        seconds = time.perf_counter() - start
        audio = np.asarray(audio, dtype=np.float32).reshape(-1)
        assert np.isfinite(audio).all() and np.sqrt(np.mean(audio**2)) > 1e-5
        assert attempts and attempts[-1]['finishReason'] == 'stop_classifier'
        path = FOLDER / (identifier + '.wav')
        rate = model.tts_model.sample_rate
        assert rate == 48000
        sf.write(path, audio, rate, subtype='PCM_16')
        with wave.open(str(path), 'rb') as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth(), wav.getnframes()) == (rate, 1, 2, len(audio))
        duration = len(audio) / rate
        row = {'id': identifier, 'valid': True, 'engine': 'official-voxcpm2-python-cpu', 'case': case, 'text': case['text'],
               'effectiveText': case['text'], 'reference': reference, 'seed': 42,
               'parameters': {'steps': 10, 'guidanceScale': 2, 'minTokens': 2, 'maxTokens': 4096, 'normalize': False, 'denoise': False, 'retryBadcase': True, 'retryBadcaseMaxTimes': 3, 'streaming': False},
               'environment': environment, 'lifecyclePath': lifecycle_path.relative_to(ROOT).as_posix(),
               'generation': {'attempts': list(attempts), 'lastSuccessfulSeed': model.tts_model.last_successful_seed},
               'synthesisSeconds': seconds, 'realTimeFactor': seconds / duration, 'firstDecodedAudioSeconds': None,
               'timingNote': 'Resident public generate API, includes reference encoding on every call/LM/DiT/AudioVAE; excludes imports/model load/WAV write. Stop-head observation hook adds a tiny host read per patch. Not a controlled parity/speed experiment versus native.',
               'modelLockSha256': sha(HERE / 'model-lock.json'), 'sourceLockSha256': sha(HERE / 'source-lock.json'),
               'configSha256': sha(HERE / 'cases.json'), 'runtimeLockSha256': sha(HERE / 'uv.lock'), 'scriptSha256': sha(Path(__file__)), 'cpuViewLockSha256': sha(view_lock_path),
               'wav': {'path': path.relative_to(ROOT).as_posix(), 'sha256': sha(path), 'sampleRate': rate, 'samples': len(audio),
                       'durationSeconds': duration, 'rms': float(np.sqrt(np.mean(audio**2))), 'peak': float(np.max(np.abs(audio)))}}
        (FOLDER / (identifier + '.json')).write_text(json.dumps(row, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        (FOLDER / (identifier + '.txt')).write_bytes(case['text'].encode('utf-8'))
        print(json.dumps({'id': identifier, 'seconds': seconds, 'duration': duration, 'rtf': seconds/duration, 'attempts': attempts}))
    handle.remove()

if __name__ == '__main__':
    main()

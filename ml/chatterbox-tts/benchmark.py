"""Official pinned Chatterbox Multilingual V3, resident CPU FP32, original texts."""
import argparse
import contextlib
import hashlib
from importlib.metadata import version
import importlib.util
import json
import os
from pathlib import Path
import platform
import random
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
FOLDER = ROOT / 'audio-examples/chatterbox-multilingual-v3'
os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', CUDA_VISIBLE_DEVICES='', TOKENIZERS_PARALLELISM='false')
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', nargs='+')
    args = parser.parse_args()
    config = load(HERE / 'cases.json')
    lock = load(HERE / 'model-lock.json')
    sources = load(HERE / 'source-lock.json')
    pending = []
    FOLDER.mkdir(parents=True, exist_ok=True)
    for case in config['cases']:
        if args.case and case['id'] not in args.case:
            continue
        assert case['text'] == next(row['text'] for row in load(ROOT / case['source'])['cases'] if row['id'] == case['id'])
        for seed in case['seeds']:
            identifier = f'python-v3-s{seed}-{case["id"]}'
            path = FOLDER / (identifier + '.json')
            if path.exists():
                saved = load(path)
                assert saved['valid'] and saved['case'] == case and saved['seed'] == seed
                assert saved['configSha256'] == sha(HERE / 'cases.json') and saved['modelLockSha256'] == sha(HERE / 'model-lock.json')
                assert sha(ROOT / saved['wav']['path']) == saved['wav']['sha256']
                print('RESUME ' + identifier)
                continue
            if (FOLDER / (identifier + '.wav')).exists():
                raise FileExistsError('Unindexed WAV: ' + identifier)
            pending.append((identifier, case, seed))
    if not pending:
        return
    for name, entry in lock['files'].items():
        assert sha(ROOT / lock['directory'] / name) == entry['sha256']
    for entry in sources.values():
        for name, digest in entry['files'].items():
            assert sha(ROOT / entry['directory'] / name) == digest, name
    reference = load(ROOT / 'ml/omnivoice-tts/model-lock.json')['reference']
    assert sha(ROOT / reference['path']) == reference['sha256']
    start = time.perf_counter()
    with contextlib.redirect_stdout(sys.stderr):
        import torch
        import numpy as np
        import soundfile as sf
        import perth
        import chatterbox.mtl_tts as implementation
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS, punc_norm
    assert sha(Path(implementation.__file__)) == sources['chatterbox']['files']['src/chatterbox/mtl_tts.py']
    torch.set_num_threads(config['threads']); torch.set_num_interop_threads(1)
    torch.manual_seed(42); np.random.seed(42); random.seed(42)
    imports_seconds = time.perf_counter() - start
    print('LOADING official Multilingual V3 CPU FP32', flush=True)
    start = time.perf_counter()
    with contextlib.redirect_stdout(sys.stderr):
        model = ChatterboxMultilingualTTS.from_local(ROOT / lock['directory'], device='cpu', t3_model='v3')
    model_seconds = time.perf_counter() - start
    assert model.sr == 24000
    assert all(p.device.type == 'cpu' and p.dtype == torch.float32 for component in (model.t3, model.s3gen, model.ve) for p in component.parameters())
    assert model.watermarker is not None and 'Dummy' not in type(model.watermarker).__name__
    start = time.perf_counter()
    with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
        model.prepare_conditionals(str(ROOT / reference['path']), exaggeration=config['parameters']['exaggeration'])
    conditionals_seconds = time.perf_counter() - start
    env = {'python': platform.python_version(), 'platform': platform.platform(), 'device': 'cpu', 'dtype': 'float32',
           'threads': config['threads'], 'language': 'ru', 't3Model': 'v3', 'maxNewTokens': 1000,
           'packages': {name: version(name) for name in ('torch','torchaudio','transformers','chatterbox-tts','resemble-perth','numpy','soundfile')},
           'russianStresserAvailable': importlib.util.find_spec('russian_text_stresser') is not None,
           'watermarker': type(model.watermarker).__name__, 'watermarkerModuleVersion': getattr(perth, '__version__', None),
           'installedMtlModuleSha256': sha(Path(implementation.__file__)),
           'attention': getattr(model.t3.tfmr.config, '_attn_implementation', None)}
    lifecycle = {'importsSeconds': imports_seconds, 'modelLoadSeconds': model_seconds, 'conditionalsSeconds': conditionals_seconds,
                 'environment': env, 'sourceLockSha256': sha(HERE / 'source-lock.json'), 'runtimeLockSha256': sha(HERE / 'uv.lock')}
    (FOLDER / ('lifecycle-' + str(time.time_ns()) + '.json')).write_text(json.dumps(lifecycle, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    call_info = {}
    original_t3 = model.t3.inference
    original_s3gen = model.s3gen.inference
    original_watermark = model.watermarker.apply_watermark
    def tracked_t3(*a, **kw):
        started = time.perf_counter(); tokens = original_t3(*a, **kw)
        call_info['t3Seconds'] = time.perf_counter() - started
        call_info['generatedTokens'] = int(tokens.shape[-1]); call_info['lastToken'] = int(tokens[0,-1])
        call_info['eosToken'] = int(model.t3.hp.stop_speech_token)
        call_info['finishReason'] = 'eos' if call_info['lastToken'] == call_info['eosToken'] else 'length'
        if call_info['finishReason'] != 'eos':
            raise ValueError('Missing speech EOS; incomplete audio not accepted')
        return tokens
    def tracked_s3gen(*a, **kw):
        started = time.perf_counter(); result = original_s3gen(*a, **kw)
        call_info['s3genSeconds'] = time.perf_counter() - started
        return result
    def tracked_watermark(*a, **kw):
        started = time.perf_counter(); result = original_watermark(*a, **kw)
        call_info['watermarkSeconds'] = time.perf_counter() - started
        return result
    model.t3.inference = tracked_t3; model.s3gen.inference = tracked_s3gen
    model.watermarker.apply_watermark = tracked_watermark
    for index, (identifier, case, seed) in enumerate(pending):
        print('START ' + identifier, flush=True)
        call_info.clear()
        torch.manual_seed(seed); np.random.seed(seed); random.seed(seed)
        started = time.perf_counter()
        with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
            wav = model.generate(case['text'], language_id='ru', **config['parameters'])
        seconds = time.perf_counter() - started
        audio = wav.squeeze().detach().cpu().numpy()
        assert audio.ndim == 1 and np.isfinite(audio).all() and np.max(np.abs(audio)) > 1e-6
        duration = len(audio) / model.sr
        assert .2 < duration < 80
        path = FOLDER / (identifier + '.wav')
        with path.open('xb') as stream:
            sf.write(stream, audio, model.sr, format='WAV', subtype='PCM_16')
        row = {'id': identifier, 'engine': 'chatterbox-official-cpu', 'valid': True, 'case': case, 'text': case['text'],
               'effectiveText': punc_norm(case['text']), 'tokenizerPreprocessedText': model.tokenizer.preprocess_text(punc_norm(case['text']), language_id='ru'),
               'seed': seed, 'reference': reference, 'parameters': config['parameters'], 'environment': env,
               'modelLockSha256': sha(HERE / 'model-lock.json'), 'sourceLockSha256': sha(HERE / 'source-lock.json'),
               'configSha256': sha(HERE / 'cases.json'), 'runtimeLockSha256': sha(HERE / 'uv.lock'), 'scriptSha256': sha(Path(__file__)),
               'synthesisSeconds': seconds, 'realTimeFactor': seconds / duration, 'generation': dict(call_info),
               'lifecycle': lifecycle, 'firstRequestInProcess': index == 0,
               'timingNote': 'Resident request includes official punctuation/tokenizer/T3/S3Gen/tail40ms trim/watermark; imports/model load/reference prep are separate. No streaming first-audio measurement.',
               'wav': {'path': path.relative_to(ROOT).as_posix(), 'sha256': sha(path), 'sampleRate': model.sr, 'durationSeconds': duration,
                       'samples': len(audio), 'rms': float(np.sqrt(np.mean(audio.astype(np.float64)**2))), 'peak': float(np.max(np.abs(audio)))}}
        (FOLDER / (identifier + '.json')).write_text(json.dumps(row, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        (FOLDER / (identifier + '.txt')).write_bytes(case['text'].encode('utf-8'))
        print(json.dumps({'id': identifier, 'seconds': seconds, 'duration': duration, 'rtf': seconds/duration, 'eos': call_info['finishReason']}), flush=True)


if __name__ == '__main__':
    main()

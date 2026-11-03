"""Sequential resident VoxCPM2 batches; original texts and existing synthetic voice."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import time
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/voxcpm2-local'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend', choices=('cpu', 'vulkan'), default='vulkan')
    parser.add_argument('--precision', choices=('f16', 'f32'), default='f16')
    parser.add_argument('--case', nargs='+')
    parser.add_argument('--tag', default='main')
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--steps', type=int, default=10)
    parser.add_argument('--timeout', type=int, default=1800)
    parser.add_argument('--cpu-portable', action='store_true')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,40}', args.tag) or args.seed < 0 or args.steps < 1:
        parser.error('Invalid experiment parameters')
    config_path = Path(__file__).parent / 'cases.json'
    config = load(config_path)
    cases = config['cases']
    if args.case:
        if not set(args.case) <= {row['id'] for row in cases}:
            parser.error('Unknown case')
        cases = [row for row in cases if row['id'] in args.case]
    for case in cases:
        assert case['text'] == next(row['text'] for row in load(ROOT / case['source'])['cases'] if row['id'] == case['id'])
    lock_path = Path(__file__).parent / 'model-lock.json'
    conversion_path = Path(__file__).parent / 'conversion-lock.json'
    conversion = load(conversion_path)
    lock = load(lock_path)
    if args.cpu_portable and args.backend != 'cpu':
        parser.error('--cpu-portable requires --backend cpu')
    native_lock_path = ROOT / conversion['nativeLockPath']
    if args.cpu_portable:
        native_lock_path = ROOT / 'ml/cosyvoice-tts/native-cpu-lock.json'
    native = load(native_lock_path)
    if not args.cpu_portable:
        assert sha(native_lock_path) == conversion['nativeLockSha256']
    for name, entry in lock['files'].items():
        assert sha(ROOT / lock['directory'] / name) == entry['sha256']
    for name, entry in native['files'].items():
        assert sha(ROOT / native['directory'] / name) == entry['sha256']
    for name, entry in conversion['files'].items():
        assert sha(ROOT / conversion['directory'] / name) == entry['sha256']
    assert sha(ROOT / lock['reference']['path']) == lock['reference']['sha256']
    FOLDER.mkdir(parents=True, exist_ok=True)
    prefix = f'{args.precision}-{args.backend}-{args.tag}-n{args.steps}-s{args.seed}'
    parameters = {'backend': args.backend, 'device': 0 if args.backend == 'vulkan' else None,
                  'threads': config['threads'], 'steps': args.steps, 'seed': args.seed, 'precision': args.precision,
                  'guidanceScale': 2.0, 'maxTokens': 4096, 'minTokens': 2, 'retryBadcase': True, 'retryBadcaseMaxTimes': 3, 'audioVaeWeightType': 'native',
                  'textPreparation': 'none', 'streaming': False}
    pending = []
    requests = []
    for case in cases:
        identifier = prefix + '-' + case['id']
        target = FOLDER / (identifier + '.json')
        if target.exists():
            saved = load(target)
            assert saved['valid'] and saved['case'] == case and saved['parameters'] == parameters
            assert saved['modelLockSha256'] == sha(lock_path) and saved['configSha256'] == sha(config_path)
            assert saved['nativeLockSha256'] == sha(native_lock_path)
            assert saved['conversionLockSha256'] == sha(conversion_path)
            assert sha(ROOT / saved['wav']['path']) == saved['wav']['sha256']
            print('RESUME ' + identifier)
            continue
        if (FOLDER / (identifier + '.wav')).exists():
            raise FileExistsError('Unindexed WAV; recover from its preserved batch log: ' + identifier)
        requests.append({'id': identifier, 'text': case['text'], 'voice_ref': str(ROOT / lock['reference']['path']),
                         'options': {'seed': str(args.seed), 'guidance_scale': '2', 'num_inference_steps': str(args.steps), 'retry_badcase': 'true', 'max_tokens': '4096'}})
        pending.append((identifier, case))
    if not pending:
        return
    stamp = str(time.time_ns())
    request_file = FOLDER / (prefix + '-' + stamp + '.requests.json')
    log_path = request_file.with_suffix('.log')
    manifest_path = request_file.with_suffix('.batch.json')
    request_file.write_text(json.dumps({'requests': requests}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    command = [str(ROOT / native['directory'] / 'audiocpp_cli.exe'), '--task', 'clon', '--family', 'voxcpm2',
               '--model', str(ROOT / lock['directory']), '--backend', args.backend,
               '--threads', str(config['threads']), '--request-sequence', str(request_file), '--out-dir', str(FOLDER),
               '--batch-manifest-out', str(manifest_path), '--session-option', 'voxcpm2.weight_type=' + args.precision, '--metrics', '--log']
    if args.backend == 'vulkan':
        command += ['--device', '0']
    print('START ' + prefix + ' (' + str(len(pending)) + ')', flush=True)
    started = time.perf_counter()
    timed_out = False
    with log_path.open('xb') as stream:
        try:
            result = subprocess.run(command, stdout=stream, stderr=subprocess.STDOUT, cwd=ROOT,
                                    creationflags=subprocess.CREATE_NO_WINDOW, timeout=args.timeout)
            code = result.returncode
        except subprocess.TimeoutExpired:
            timed_out = True
            code = None
    wall = time.perf_counter() - started
    execution = {'command': command, 'returnCode': code, 'timedOut': timed_out, 'wallSecondsIncludingLoad': wall,
                 'requestFile': request_file.relative_to(ROOT).as_posix(), 'requestSha256': sha(request_file),
                 'log': log_path.relative_to(ROOT).as_posix(), 'logSha256': sha(log_path)}
    request_file.with_suffix('.execution.json').write_text(json.dumps(execution, indent=2) + '\n', encoding='utf-8')
    log = log_path.read_text(encoding='utf-8', errors='replace')
    sections = re.split(r'(?m)^request_index=\d+\s*$', log)
    import numpy as np
    completed = 0
    for index, (identifier, case) in enumerate(pending):
        if index + 1 >= len(sections):
            break
        section = sections[index + 1]
        if 'request_id=' + identifier not in section:
            raise ValueError('Unexpected batch order')
        match = re.search(r'\[TIMING\] request\.' + re.escape(identifier) + r'\.wall_ms\s+([\d.eE+-]+)', section)
        if not match:
            break
        timers = {name: float(value) for name, value in re.findall(r'\[TIMING[^\]]*\]\s+([\w.]+)\s+([-+\d.eE]+)', sections[index])}
        seconds = float(match.group(1)) / 1000
        path = FOLDER / (identifier + '.wav')
        with wave.open(str(path), 'rb') as reader:
            rate, channels, width, samples = reader.getframerate(), reader.getnchannels(), reader.getsampwidth(), reader.getnframes()
            audio = np.frombuffer(reader.readframes(samples), dtype='<i2').astype(np.float64) / 32768
        duration = samples / rate
        assert (rate, channels, width) == (48000, 1, 2) and .2 < duration < 120
        rms = float(np.sqrt(np.mean(audio ** 2)))
        assert rms > 1e-5
        row = {'id': identifier, 'engine': 'voxcpm2-audio.cpp-' + args.backend, 'case': case, 'text': case['text'],
               'effectiveText': case['text'], 'valid': True, 'parameters': parameters, 'reference': lock['reference'],
               'configSha256': sha(config_path), 'modelLockSha256': sha(lock_path), 'nativeLockSha256': sha(native_lock_path),
               'nativeLockPath': native_lock_path.relative_to(ROOT).as_posix(), 'conversionLockSha256': sha(conversion_path),
               'scriptSha256': sha(Path(__file__)), 'synthesisSeconds': seconds, 'realTimeFactor': seconds / duration,
               'nativeMetrics': timers, 'coldReference': index == 0, 'batch': execution,
               'firstDecodedAudioSeconds': None, 'eosVerified': False,
               'completionNote': 'CLI completed request and wrote WAV. This unmodified release does not expose the stop-classifier finish reason or generated patch count; do not claim stop/EOS validation. Word completeness checked separately with ASR.',
               'timingNote': 'Resident request time excludes load and CLI WAV write, includes reference prep/LM/DiT/AudioVAE. First request includes cold reference; subsequent reference reuse. No streaming TTFA measurement.',
               'wav': {'path': path.relative_to(ROOT).as_posix(), 'sha256': sha(path), 'sampleRate': rate,
                       'samples': samples, 'durationSeconds': duration, 'rms': rms, 'peak': float(np.max(np.abs(audio)))}}
        (FOLDER / (identifier + '.json')).write_text(json.dumps(row, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        (FOLDER / (identifier + '.txt')).write_bytes(case['text'].encode('utf-8'))
        print(json.dumps({'id': identifier, 'seconds': seconds, 'duration': duration, 'rtf': seconds / duration}), flush=True)
        completed += 1
    if code != 0 or timed_out or completed != len(pending):
        print('\n'.join(log.splitlines()[-14:]))
        raise RuntimeError('Incomplete native batch; all logs/completed WAVs retained')


if __name__ == '__main__':
    main()

"""Sequential resident audio.cpp batch using the pinned original SafeTensors."""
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
FOLDER = ROOT / 'audio-examples/omnivoice-cpu'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', choices=('f32', 'f16', 'f16-fa'), default='f16')
    parser.add_argument('--steps', type=int, choices=(8, 16, 32), default=32)
    parser.add_argument('--group', choices=('bench', 'listening', 'normalized', 'auto', 'fast'), default='bench')
    parser.add_argument('--case', nargs='+')
    parser.add_argument('--cases-file', help='Explicit immutable comparison case file')
    parser.add_argument('--timeout', type=int, default=7200, help='Whole resident batch limit, seconds')
    parser.add_argument('--probe-prefix', help='Separate probe-* names for preserved diagnostic replays')
    args = parser.parse_args()
    FOLDER.mkdir(parents=True, exist_ok=True)
    lock_path = ROOT / 'ml/omnivoice-tts/model-lock.json'
    native_lock_path = ROOT / 'ml/omnivoice-tts/native-lock.json'
    lock = json.loads(lock_path.read_text(encoding='utf-8'))
    native = json.loads(native_lock_path.read_text(encoding='utf-8'))
    runtime = ROOT / native['directory']
    for name, entry in native['files'].items():
        if sha(runtime / name) != entry['sha256']:
            raise ValueError('Native runtime changed')
    for name, entry in lock['files'].items():
        if sha(ROOT / lock['directory'] / name) != entry['sha256']:
            raise ValueError('Original model changed')
    reference = lock['reference']
    if sha(ROOT / reference['path']) != reference['sha256']:
        raise ValueError('Reference changed')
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
        parser.error('No cases')
    normalize = None
    if args.group == 'normalized':
        sys.path.insert(0, str(ROOT / lock['sourceDirectory']))
        from omnivoice.utils.text import normalize_text
        normalize = normalize_text
    prefix = f'native-{args.profile}-{args.group}-n{args.steps}'
    if args.probe_prefix:
        assert re.fullmatch(r'probe-[a-zA-Z0-9_-]{1,70}',args.probe_prefix)
        prefix = args.probe_prefix
    parameters = {'backend': 'vulkan', 'device': 0, 'threads': 4, 'steps': args.steps, 'seed': 42,
                  'language': 'ru', 'generatorWeightType': 'native' if args.profile == 'f32' else 'f16',
                  'codecWeightType': 'native', 'perfMode': 'flash_attention' if args.profile == 'f16-fa' else 'off',
                  'normalizeText': args.group == 'normalized',
                  'voiceMode': 'auto' if args.group == 'auto' else 'synthetic-qwen-russian-reference'}
    pending = []; requests = []
    for case in cases:
        identifier = prefix + '-' + case['id']
        output = FOLDER / (identifier + '.json')
        if output.exists():
            previous = json.loads(output.read_text(encoding='utf-8'))
            if previous['parameters'] != parameters or previous['case'] != case or previous['modelLockSha256'] != sha(lock_path):
                raise ValueError('Saved case differs')
            if sha(ROOT / previous['wav']['path']) != previous['wav']['sha256']:
                raise ValueError('Saved WAV changed')
            print('RESUME ' + identifier)
            continue
        if (FOLDER / (identifier + '.wav')).exists():
            raise FileExistsError('Unindexed WAV; recover using the original batch log: ' + identifier)
        effective = normalize(case['text'], 'ru') if normalize else case['text']
        request = {'id': identifier, 'text': effective, 'language': 'ru',
                   'options': {'seed': '42', 'num_inference_steps': str(args.steps), 'guidance_scale': '2.0'}}
        if args.group != 'auto':
            request['voice_ref'] = str(ROOT / reference['path'])
            request['options']['reference_text'] = reference['text']
        requests.append(request); pending.append((identifier, case, effective))
    if not pending:
        return
    # Unique batch artifacts allow a later resumed subset without overwriting logs.
    stamp = str(time.time_ns())
    request_file = FOLDER / (prefix + '-' + stamp + '.requests.json')
    log_path = FOLDER / (prefix + '-' + stamp + '.log')
    batch_manifest = FOLDER / (prefix + '-' + stamp + '.batch.json')
    request_file.write_text(json.dumps({'requests': requests}, ensure_ascii=False, indent=2), encoding='utf-8')
    command = [str(runtime / 'audiocpp_cli.exe'), '--task', 'tts', '--family', 'omnivoice',
               '--model', str(ROOT / lock['directory']), '--backend', 'vulkan', '--device', '0', '--threads', '4',
               '--request-sequence', str(request_file), '--out-dir', str(FOLDER),
               '--batch-manifest-out', str(batch_manifest), '--metrics', '--log']
    if args.profile != 'f32':
        command += ['--session-option', 'omnivoice.generator_weight_type=f16']
    if args.profile == 'f16-fa':
        command += ['--session-option', 'omnivoice.perf_mode=flash_attention']
    print('START BATCH ' + prefix + ' (' + str(len(pending)) + ')', flush=True)
    started = time.perf_counter()
    with log_path.open('xb') as log:
        process = subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, cwd=ROOT,
                                 creationflags=subprocess.CREATE_NO_WINDOW, timeout=args.timeout)
    wall = time.perf_counter() - started
    log = log_path.read_text(encoding='utf-8', errors='replace')
    if process.returncode:
        raise RuntimeError('Native batch failed, preserved log: ' + log_path.name)
    # Step and session timers precede each request_id marker in --log output.
    sections = re.split(r'(?m)^request_index=\d+\s*$', log)
    preceding = sections[0]
    import numpy as np
    for index, (identifier, case, effective) in enumerate(pending):
        section = sections[index + 1]
        marker = 'request_id=' + identifier
        if marker not in section:
            raise ValueError('Unexpected batch result order')
        timers = {name: float(value) for name, value in re.findall(r'\[(?:TIMING)(?:[^\]]*)\]\s+([\w.]+)\s+([-+\d.eE]+)', preceding)}
        if int(timers.get('omnivoice.generator.decode_steps', 0)) != args.steps:
            raise ValueError('Missing completed diffusion step count for ' + identifier)
        match = re.search(r'\[TIMING\] request\.' + re.escape(identifier) + r'\.wall_ms\s+([\d.eE+-]+)', section)
        if match is None:
            raise ValueError('Missing request timing')
        seconds = float(match.group(1)) / 1000
        path = FOLDER / (identifier + '.wav')
        with wave.open(str(path), 'rb') as reader:
            rate, channels, width, samples = reader.getframerate(), reader.getnchannels(), reader.getsampwidth(), reader.getnframes()
            data = np.frombuffer(reader.readframes(samples), dtype='<i2').astype(np.float64) / 32768
        duration = samples / rate
        if (rate, channels, width) != (24000, 1, 2) or not 0.2 < duration < 120 or np.sqrt(np.mean(data ** 2)) < 1e-5:
            raise ValueError('Invalid waveform')
        row = {'id': identifier, 'group': args.group, 'engine': 'audio.cpp-vulkan', 'case': case, 'text': case['text'],
               'effectiveText': effective, 'parameters': parameters, 'coldModel': index == 0,
               'modelLockSha256': sha(lock_path), 'nativeLockSha256': sha(native_lock_path),
               'scriptSha256': sha(Path(__file__)), 'command': command,
               'batch': {'requestFile': request_file.relative_to(ROOT).as_posix(), 'requestSha256': sha(request_file),
                         'log': log_path.relative_to(ROOT).as_posix(), 'logSha256': sha(log_path),
                         'manifest': batch_manifest.relative_to(ROOT).as_posix(), 'wallSecondsIncludingLoad': wall},
               'reference': reference if args.group != 'auto' else None, 'synthesisSeconds': seconds,
               'realTimeFactor': seconds / duration, 'nativeMetrics': timers,
               'firstDecodedAudioSeconds': None, 'status': 'ok',
               'iterativeCalls': [{'texts': [effective], 'scheduledSteps': args.steps,
                                   'observedDecodeSteps': int(timers['omnivoice.generator.decode_steps'])}],
               'finishReason': 'all_scheduled_diffusion_steps_completed',
               'timingNote': 'Resident request wall includes encoding/prompt/generation/decode/postprocessing, excludes model load and CLI WAV save. Internal first-audio latency not measured. No EOS: estimated audio duration.',
               'wav': {'path': path.relative_to(ROOT).as_posix(), 'sha256': sha(path), 'sampleRate': rate,
                       'samples': samples, 'durationSeconds': duration, 'rms': float(np.sqrt(np.mean(data ** 2))),
                       'peak': float(np.max(np.abs(data)))}}
        with (FOLDER / (identifier + '.json')).open('x', encoding='utf-8') as output:
            json.dump(row, output, ensure_ascii=False, indent=2); output.write('\n')
        (FOLDER / (identifier + '.txt')).write_bytes(case['text'].encode('utf-8'))
        print(json.dumps({'id': identifier, 'seconds': seconds, 'rtf': seconds / duration}, ensure_ascii=False))
        preceding = section


if __name__ == '__main__':
    main()

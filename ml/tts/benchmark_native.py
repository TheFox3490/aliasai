"""Sequential, full-EOS native TTS timings. No streaming or app integration."""
import argparse
import array
import ctypes
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-benchmark-20261102'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


class Counters(ctypes.Structure):
    _fields_ = [('cb', ctypes.c_ulong), ('faults', ctypes.c_ulong)] + [
        (name, ctypes.c_size_t) for name in ('peak', 'working', 'peak_paged', 'paged', 'peak_nonpaged', 'nonpaged', 'pagefile', 'peak_pagefile')]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('native-cpu', 'vulkan-talker', 'vulkan-all'), required=True)
    parser.add_argument('--case', required=True)
    parser.add_argument('--id', help='Override output basename for explicitly labelled diagnostic attempts')
    parser.add_argument('--timeout', type=int, default=600)
    parser.add_argument('--debug-logs', action='store_true')
    parser.add_argument('--build', help='Isolated runtime directory name override')
    parser.add_argument('--cases-file', default='ml/tts/benchmark-cases.json')
    parser.add_argument('--output-dir', default=str(FOLDER.relative_to(ROOT)))
    args = parser.parse_args()
    config_path = (ROOT / args.cases_file).resolve()
    folder = (ROOT / args.output_dir).resolve()
    if not config_path.is_relative_to(ROOT) or not any(folder.is_relative_to(ROOT / target) for target in ('audio-examples', 'artifacts/tts-jobs')):
        parser.error('Case file/output directory must stay in the workspace audio experiment')
    config = json.loads(config_path.read_text(encoding='utf-8'))
    if (config['voice'], config['language'], config['threads']) != ('aiden', 'Russian', 8):
        parser.error('This native benchmark uses Aiden, Russian, eight CPU threads')
    case = next(item for item in config['cases'] if item['id'] == args.case)
    identifier = args.id or f'{args.engine}-{args.case}'
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,90}', identifier):
        parser.error('Invalid output ID')
    folder.mkdir(parents=True, exist_ok=True)
    prefix = folder / identifier
    if any(folder.glob(identifier + '.*')):
        raise FileExistsError(prefix)
    if args.build and not re.fullmatch(r'[a-zA-Z0-9_-]+', args.build):
        parser.error('Invalid build name')
    build = ROOT / '.runtime' / (args.build or ('llama-qwen-tts-corrected-cpu' if args.engine == 'native-cpu' else 'llama-qwen-tts-corrected-vulkan'))
    metadata = json.loads((build / 'build-result.json').read_text(encoding='utf-8-sig'))
    binary = build / metadata['binary']
    if sha(binary) != metadata['binarySha256']:
        raise ValueError('Native binary changed')
    for dll in metadata.get('dlls', []):
        if sha(build / 'bin' / dll['name']) != dll['sha256']:
            raise ValueError('Native DLL changed')
    model_lock = json.loads((ROOT / 'ml/tts/voice-parity-model-lock.json').read_text(encoding='utf-8'))
    artifact = next(item for item in model_lock['artifacts'] if item['embeddingType'] == 'F32' and 'embf32' in item['path'])
    model = ROOT / artifact['path']
    mmproj = ROOT / '.models/qwen3-tts-0.6b-customvoice-llamacpp/mmproj-customvoice-F16.gguf'
    if sha(model) != artifact['sha256'] or sha(mmproj) != '51bc7b9889772819be5f0473e75b7d78a21b6f6f4131394a7b12902d5045788e':
        raise ValueError('GGUF changed')
    text = case['text']
    if text != text.strip() or '\r' in text:
        raise ValueError('Benchmark text has unexpected outer whitespace/CR')
    output = prefix.with_suffix('.wav')
    command = [str(binary), '-m', str(model), '--mmproj', str(mmproj), '-p', text,
        '--tts-lang', 'ru', '--tts-voice', 'aiden', '-c', '2048', '-b', '512', '-ub', '512',
        '-n', str(config['maxNewTokens']), '-t', '8', '-tb', '8', '-ngl', '0' if args.engine == 'native-cpu' else '99',
        '--temp', '0.9', '--top-k', '50', '--top-p', '1', '--min-p', '0', '--repeat-penalty', '1.05',
        '--repeat-last-n', '2048', '--seed', str(config['seed']), '-fit', 'off', '--verbosity', '5' if args.debug_logs else '3', '--output', str(output)]
    if args.engine != 'vulkan-all':
        command.append('--no-mmproj-offload')
    if args.engine != 'native-cpu':
        command += ['--device', 'Vulkan0']
    else:
        command += ['--device', 'none']
    env = {key:value for key,value in os.environ.items() if not key.startswith('ALIASAI_TTS_')}
    # Isolate the dynamic backend search from other experiments.
    env.pop('GGML_BACKEND_PATH', None)
    prefix.with_suffix('.txt').write_bytes(text.encode('utf-8'))
    started = time.perf_counter()
    peak = 0
    timed_out = False
    with prefix.with_suffix('.log').open('xb') as stream:
        child = subprocess.Popen(command, cwd=build / 'bin', env=env, stdout=stream, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        while True:
            counters = Counters(); counters.cb = ctypes.sizeof(counters)
            if ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(int(child._handle)), ctypes.byref(counters), counters.cb):
                peak = max(peak, counters.peak)
            try:
                child.wait(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                if time.perf_counter() - started > args.timeout:
                    child.kill(); child.wait(); timed_out = True; break
    wall = time.perf_counter() - started
    log_path = prefix.with_suffix('.log')
    logs = log_path.read_text(encoding='utf-8', errors='replace')
    matched = re.search(r'timings: prompt eval ([\d.]+)s \+ generation ([\d.]+)s \+ vocoder ([\d.]+)s = total ([\d.]+)s', logs)
    eos = 'Qwen codec EOS reached: token 154086' in logs
    speaker = "built-in Qwen voice 'aiden', token 154797" in logs
    gpu_lines = [line for line in logs.splitlines() if re.search(r'Vulkan|offload|CLIP using|backend', line, re.I)]
    report = {'id':identifier, 'engine':args.engine, 'case':case, 'textUtf8Sha256':hashlib.sha256(text.encode()).hexdigest(),
        'seed':config['seed'], 'voice':config['voice'], 'command':command, 'build':metadata,
        'modelSha256':artifact['sha256'], 'mmprojSha256':sha(mmproj), 'exitCode':child.returncode,
        'timedOut':timed_out, 'wallSeconds':wall, 'peakWorkingSetBytes':peak, 'eos':eos, 'speaker':speaker,
        'logSha256':sha(log_path), 'gpuEvidence':gpu_lines, 'scriptSha256':sha(Path(__file__)),
        'configPath':config_path.relative_to(ROOT).as_posix(), 'configSha256':sha(config_path),
        'timingCaveat':'New process per native request; OS/shader caches not cleared. generation includes windowed vocoder; finalVocoder is only the final remainder. Non-synthesis overhead includes startup/model load/setup/write/teardown, not pure model load. No streaming TTFA measurement.'}
    if matched:
        report['timing'] = dict(zip(('promptSeconds','generationSeconds','finalVocoderSeconds','synthesisSeconds'), map(float, matched.groups())))
        report['timing']['nonSynthesisSeconds'] = wall - report['timing']['synthesisSeconds']
    valid = child.returncode == 0 and not timed_out and eos and speaker and matched is not None and output.exists()
    if valid:
        with wave.open(str(output), 'rb') as audio:
            assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()) == (1,2,24000,'NONE')
            samples = array.array('h', audio.readframes(audio.getnframes()))
            duration = len(samples) / 24000
        frames = int(re.search(r'speech termination: model stop after (\d+) frames', logs).group(1))
        rms = math.sqrt(sum(sample*sample for sample in samples)/len(samples))/32768
        assert len(samples) == frames*1920 and 0.5 < duration < 80 and rms > 1e-5
        report['wav'] = {'path':str(output.relative_to(ROOT)), 'sha256':sha(output), 'durationSeconds':duration, 'frames':frames, 'rms':rms, 'peak':max(abs(v) for v in samples)/32768}
        report['timing']['realTimeFactor'] = report['timing']['synthesisSeconds']/duration
        report['timing']['wallRealTimeFactor'] = wall/duration
    report['valid'] = bool(valid)
    prefix.with_suffix('.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({key:report.get(key) for key in ('id','valid','exitCode','wallSeconds','timing','wav','gpuEvidence')},ensure_ascii=False,indent=2))
    if not valid:
        print('\n'.join(logs.splitlines()[-18:]))
    return 0 if valid else 1


if __name__ == '__main__':
    raise SystemExit(main())

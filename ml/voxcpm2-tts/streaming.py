"""Cold native streaming probe: observe first complete chunk WAV, not speaker TTFA."""
import json
from pathlib import Path
import subprocess
import sys
import time
import wave
from prepare import ROOT, HERE, sha

sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)

def main():
    load = lambda p: json.loads(p.read_text(encoding='utf-8'))
    folder = ROOT / 'audio-examples/voxcpm2-local'
    identifier = 'stream-f16-vulkan-n10-s42-hardware'
    metadata = folder / (identifier + '.json')
    if metadata.exists():
        row = load(metadata)
        assert sha(ROOT / row['wav']['path']) == row['wav']['sha256']
        print('RESUME ' + identifier)
        return
    chunks = folder / (identifier + '-chunks')
    chunks.mkdir(exist_ok=False)
    original = load(HERE / 'model-lock.json')
    conversion = load(HERE / 'conversion-lock.json')
    native = load(ROOT / conversion['nativeLockPath'])
    for name, item in original['files'].items():
        assert sha(ROOT / original['directory'] / name) == item['sha256']
    for name, item in conversion['files'].items():
        assert sha(ROOT / conversion['directory'] / name) == item['sha256']
    for name, item in native['files'].items():
        assert sha(ROOT / native['directory'] / name) == item['sha256']
    case = next(c for c in load(HERE / 'cases.json')['cases'] if c['id'] == 'hardware')
    text_path = folder / (identifier + '.txt')
    text_path.write_bytes(case['text'].encode('utf-8'))
    wav_path = folder / (identifier + '.wav')
    command = [str(ROOT / native['directory'] / 'audiocpp_cli.exe'), '--family', 'voxcpm2', '--task', 'clon',
               '--model', str(ROOT / original['directory']), '--backend', 'vulkan', '--device', '0', '--threads', '8',
               '--mode', 'streaming', '--text', case['text'], '--voice-ref', str(ROOT / original['reference']['path']),
               '--session-option', 'voxcpm2.weight_type=f16', '--request-option', 'retry_badcase=false',
               '--request-option', 'num_inference_steps=10', '--request-option', 'guidance_scale=2', '--request-option', 'seed=42',
               '--out-dir', str(chunks), '--out', str(wav_path), '--log']
    log = folder / (identifier + '.log')
    started = time.perf_counter()
    observations = {}
    timed_out = False
    with log.open('xb') as stream:
        process = subprocess.Popen(command, stdout=stream, stderr=subprocess.STDOUT, cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW)
        def observe():
            for path in chunks.glob('*.wav'):
                if path.name in observations:
                    continue
                try:
                    with wave.open(str(path), 'rb') as wav:
                        count = wav.getnframes()
                        if count and len(wav.readframes(count)) == count * wav.getsampwidth() * wav.getnchannels():
                            observations[path.name] = {'secondsSinceProcessStart': time.perf_counter() - started,
                                                       'durationSeconds': count / wav.getframerate()}
                except (OSError, EOFError, wave.Error):
                    pass
        while process.poll() is None:
            observe()
            if time.perf_counter() - started > 900:
                timed_out = True; process.kill(); break
            time.sleep(.02)
        code = process.wait()
        observe()
    wall = time.perf_counter() - started
    execution = {'command': command, 'returnCode': code, 'timedOut': timed_out, 'processWallSeconds': wall,
                 'observations': observations, 'logSha256': sha(log)}
    (chunks / 'execution.json').write_text(json.dumps(execution, indent=2) + '\n', encoding='utf-8')
    assert code == 0 and not timed_out and observations, log.read_text(encoding='utf-8', errors='replace')[-1500:]
    import re
    section = log.read_text(encoding='utf-8', errors='replace')
    metrics = {name: float(value) for name, value in re.findall(r'\[TIMING[^\]]*\]\s+([\w.]+)\s+([-+\d.eE]+)', section)}
    with wave.open(str(wav_path), 'rb') as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (48000, 1, 2)
        frames = wav.getnframes(); duration = frames / 48000
        merged_pcm = wav.readframes(frames)
    ordered = sorted(chunks.glob('chunk_*.wav'), key=lambda p: int(p.stem.split('_')[-1]))
    all_pcm = []
    for path in ordered:
        with wave.open(str(path), 'rb') as chunk:
            assert (chunk.getframerate(), chunk.getnchannels(), chunk.getsampwidth()) == (48000, 1, 2)
            all_pcm.append(chunk.readframes(chunk.getnframes()))
    assert b''.join(all_pcm) == merged_pcm, 'Streaming chunks must reconstruct the complete final WAV'
    for name in observations:
        observations[name]['sha256'] = sha(chunks / name)
    seconds = metrics['session.wall_ms'] / 1000
    first = min(o['secondsSinceProcessStart'] for o in observations.values())
    row = {'id': identifier, 'valid': True, 'engine': 'voxcpm2-audio.cpp-vulkan-streaming', 'case': case, 'text': case['text'],
           'effectiveText': case['text'], 'reference': original['reference'], 'parameters': {'precision': 'f16', 'steps': 10,
           'guidanceScale': 2, 'seed': 42, 'streaming': True, 'retryBadcase': False, 'streamChunkPolicy': 'grow', 'streamFramesPerEvent': 4, 'streamLeftContext': 3},
           'synthesisSeconds': seconds, 'realTimeFactor': seconds / duration, 'firstDecodedAudioSeconds': None,
           'firstCompleteChunkFileSecondsIncludingLoad': first, 'processWallSecondsIncludingLoad': wall,
           'nativeMetrics': metrics, 'execution': execution, 'eosVerified': False,
           'timingNote': '20ms polling of complete nonempty chunk WAVs; first usable file measured from process start INCLUDING model load/reference prep/encoding/write. This is not warm TTFA, a decoder callback or physical playback latency. Resident session.wall_ms from native log excludes loading. CLI does not expose stop reason.',
           'modelLockSha256': sha(HERE / 'model-lock.json'), 'conversionLockSha256': sha(HERE / 'conversion-lock.json'),
           'nativeLockSha256': sha(ROOT / conversion['nativeLockPath']), 'scriptSha256': sha(Path(__file__)),
           'wav': {'path': wav_path.relative_to(ROOT).as_posix(), 'sha256': sha(wav_path), 'sampleRate': 48000, 'samples': frames, 'durationSeconds': duration}}
    metadata.write_text(json.dumps(row, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (chunks / 'execution.json').write_text(json.dumps(execution, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'id': identifier, 'seconds': seconds, 'duration': duration, 'firstChunkIncludingLoad': first, 'chunks': len(observations)}))

if __name__ == '__main__':
    main()

"""Use the verified local engine runners for one studio utterance."""
import contextlib
import json
from pathlib import Path
import runpy
import sys


ROOT = Path(__file__).resolve().parents[2]
engine = sys.argv[1]
job_dir = Path(sys.argv[2]).resolve()
if job_dir.parent != (ROOT / 'artifacts/tts-jobs').resolve():
    raise ValueError('Invalid TTS scratch directory')
request = json.load(sys.stdin)
file = job_dir / 'cases.json'
file.write_text(json.dumps({'voice': 'aiden', 'language': 'Russian', 'threads': 8 if engine == 'qwen' else 4,
                            'seed': 42, 'maxNewTokens': 1024, 'cases': [{'id': 'clip', 'text': request['text']}]},
                           ensure_ascii=False), encoding='utf-8')
if engine == 'qwen':
    script, identifier = 'ml/tts/benchmark_native.py', 'vulkan-all-clip'
    args = ['--engine', 'vulkan-all', '--build', 'llama-qwen-tts-corrected-release-ggml', '--debug-logs', '--output-dir', str(job_dir)]
elif engine == 'moss':
    voice = request['voice']
    script, identifier = 'ml/moss-tts/benchmark.py', f'bench-{voice.lower()}-t4-s1-clip'
    args = ['--voice', voice, '--threads', '4']
elif engine == 'omni':
    script, identifier = 'ml/omnivoice-tts/native.py', 'native-f16-fa-fast-n8-clip'
    args = ['--profile', 'f16-fa', '--group', 'fast', '--steps', '8']
elif engine == 'cosy':
    script, identifier = 'ml/cosyvoice-tts/benchmark.py', 'q8_0-vulkan-main-n10-s42-clip'
    args = []
else:
    raise ValueError('Unsupported engine')
sys.argv = [script, '--cases-file', str(file), '--case', 'clip', *args]
with contextlib.redirect_stdout(sys.stderr):
    main = runpy.run_path(str(ROOT / script))['main']
    main.__globals__['FOLDER'] = job_dir
    if main():
        raise RuntimeError('Synthesis did not finish')
record = json.loads((job_dir / (identifier + '.json')).read_text(encoding='utf-8'))
if not record.get('valid', record.get('status') == 'ok'):
    raise RuntimeError('TTS returned an incomplete recording')
print(json.dumps({'id': identifier, 'record': record}, ensure_ascii=False))

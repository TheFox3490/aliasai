const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'artifacts');
fs.mkdirSync(artifacts, { recursive: true });
const output = fs.mkdtempSync(path.join(artifacts, 'windows-release-'));
const client = path.join(output, 'AliasAI');
const inference = path.join(output, 'AliasAI-Inference');

function copy(source, target, filter) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(path.join(root, source), target, { recursive: true, filter });
}

copy('node_modules/electron/dist', client);
const app = path.join(client, 'resources', 'app');
copy('dist', path.join(app, 'dist'));
const benchmarkFiles = new Set(['asr.cjs', 'llama.cjs', 'tts.cjs', 'studio-process.cjs']);
copy('dist-electron', path.join(app, 'dist-electron'), source => !benchmarkFiles.has(path.basename(source)));
copy('prompts/tts-normalization-gemma-v1.txt', path.join(app, 'prompts', 'tts-normalization-gemma-v1.txt'));
copy('prompts/tts-normalization-gemma-full-v1.txt', path.join(app, 'prompts', 'tts-normalization-gemma-full-v1.txt'));
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'aliasai', version: require('../package.json').version,
  type: 'module', main: 'dist-electron/electron/main.cjs' }));
fs.renameSync(path.join(client, 'electron.exe'), path.join(client, 'AliasAI.exe'));

for (const file of [
  'inference', '.python-version', 'pyproject.toml', 'uv.lock',
  'ml/asr_worker.py', 'ml/gigaam_worker.py', 'ml/worker_common.py', 'ml/model-lock.json', 'ml/gigaam-model-lock.json',
  'ml/prepare_model.py', 'ml/prepare_gigaam.py', 'ml/prepare_gemma.py', 'ml/prepare_llama.py', 'ml/prepare_llama_vulkan.py',
  'ml/prepare_qwen.py', 'ml/qwen-model-lock.json',
  'ml/gemma-model-lock.json', 'ml/llama-runtime-lock.json', 'ml/llama-vulkan-runtime-lock.json',
  'ml/omnivoice-tts/prepare_native.py', 'ml/omnivoice-tts/native-lock.json', 'ml/omnivoice-tts/model-lock.json', 'ml/cosyvoice-tts/model-q8_0-lock.json',
  'ml/silero-tts/worker.py', 'ml/silero-tts/benchmark.py', 'ml/silero-tts/prepare.py',
  'ml/silero-tts/model-lock.json', 'ml/silero-tts/pyproject.toml', 'ml/silero-tts/uv.lock',
  'ml/tts-normalization/guarded.py', 'ml/tts-normalization/normalize_text.py', 'ml/tts-normalization/pyproject.toml', 'ml/tts-normalization/uv.lock',
]) copy(file, path.join(inference, file), source => path.basename(source) !== '__pycache__');

const reference = 'audio-examples/qwen3-tts-benchmark-20261102/python-short.wav';
if (fs.existsSync(path.join(root, reference))) copy(reference, path.join(inference, reference));
for (const runtime of ['llama-b12032', 'llama-b12032-vulkan', 'audio-cpp-v0.9.3-vulkan', 'audio-cpp-v0.9.3-cpu-portable']) {
  const directory = `.runtime/${runtime}`;
  if (fs.existsSync(path.join(root, directory))) {
    copy(directory, path.join(inference, directory), source => !source.endsWith('.zip'));
  }
}
console.log(output);

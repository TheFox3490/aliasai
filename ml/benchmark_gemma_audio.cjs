// Real audio replay with the existing request/parser/engine, outside the production catalog.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const root = path.resolve(__dirname, '..');
const { audioEncoderPlacement, assertComparableConfig } = require('./gemma_audio_probe_common.cjs');
const { LlamaServerEngine, gemmaConfiguration, verifyLlamaAssets } = require(path.join(root, 'dist-electron/electron/llama.cjs'));
const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, args) => {
  if (index % 2 === 0) pairs.push([value.replace(/^--/, ''), args[index + 1]]);
  return pairs;
}, []));
const profile = options.profile ?? 'vulkan-cpu-audio';
if (!['cpu', 'vulkan-cpu-audio', 'vulkan-gpu-audio'].includes(profile)) throw Error('Unknown profile');
const fixtureFile = fs.readFileSync(path.join(root, 'artifacts/gemma-vulkan-audio-path.txt'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
const indices = !options.indices || options.indices === 'all' ? fixture.items.map((_, i) => i) : options.indices.split(',').map(Number);
if (!indices.length || indices.some(i => !Number.isInteger(i) || !fixture.items[i])) throw Error('Invalid indices');
const vulkan = profile !== 'cpu', gpuAudio = profile === 'vulkan-gpu-audio';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const lockHash = file => sha(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
const result = { profile, fixtureSha256: sha(fs.readFileSync(fixtureFile)), baselineReportId: fixture.baselineReportId,
  scope: 'transcription of copied WAV only; no guessing, no catalog writes', phase: 'setup', items: [],
  config: { ...gemmaConfiguration(root, 'gemma4-e4b-no-thinking', 8, 180000),
    pipeline: 'gemma4-e4b-audio-probe-v1', device: vulkan ? 'vulkan' : 'cpu',
    runtime: vulkan ? 'llama.cpp-b12032-win-vulkan-x64' : 'llama.cpp-b12032-win-cpu-x64',
    runtimeLockSha256: lockHash(path.join(root, vulkan ? 'ml/llama-vulkan-runtime-lock.json' : 'ml/llama-runtime-lock.json')),
    audioEncoderDevice: gpuAudio ? 'Vulkan0' : 'CPU' } };
assertComparableConfig(result.config, fixture.baselineConfig);
const output = path.join(fixture.directory, `audio-${profile}-${Date.now()}.json`);
const save = () => fs.writeFileSync(output, JSON.stringify(result, null, 2));
save();
console.info(JSON.stringify({ output, profile, items: indices.length, phase: 'setup' }));
let child, log;
const platform = {
  async verify(workspace, signal) {
    const cpu = await verifyLlamaAssets(workspace, signal);
    if (!vulkan) return cpu;
    const runtime = JSON.parse(fs.readFileSync(path.join(root, 'ml/llama-vulkan-runtime-lock.json'), 'utf8'));
    for (const [name, expected] of Object.entries(runtime.files)) {
      if (path.basename(name) !== name) throw Error('Invalid runtime path');
      const asset = path.join(root, runtime.directory, name), stat = fs.lstatSync(asset);
      if (stat.isSymbolicLink() || stat.size !== expected.bytes || sha(fs.readFileSync(asset)) !== expected.sha256) throw Error('Vulkan runtime SHA mismatch');
      signal.throwIfAborted();
    }
    const devices = execFileSync(path.join(root, runtime.directory, runtime.server), ['--list-devices'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (!/^\s*Vulkan0:.*Iris.*Xe/m.test(devices)) throw Error('Expected Iris Xe as Vulkan0');
    result.availableDevices = devices;
    return { model: cpu.model, runtime };
  },
  launch(executable, original) {
    const args = [...original];
    if (vulkan) {
      args[args.indexOf('-ngl') + 1] = 'all';
      args.push('--device', 'Vulkan0', '--log-verbosity', '4');
      if (gpuAudio) {
        const cpuFlag = args.indexOf('--no-mmproj-offload');
        if (cpuFlag < 0) throw Error('Expected the baseline CPU encoder flag');
        args.splice(cpuFlag, 1);
        args.push('--mmproj-device', 'Vulkan0');
      }
    }
    const safe = [...args]; safe[safe.indexOf('--api-key') + 1] = '<private>';
    result.serverArgs = safe;
    result.phase = 'loading'; save();
    log = fs.createWriteStream(path.join(fixture.directory, path.basename(output, '.json') + '.server.log'));
    child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HF_HUB_OFFLINE: '1' } });
    child.stdout.on('data', data => log.write(data)); child.stderr.on('data', data => log.write(data));
    return child;
  },
};
const engine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', platform);
(async () => {
  try {
    for (const index of indices) {
      const source = fixture.items[index], started = performance.now();
      const value = { index, sourceId: source.id, sourceSha256: source.sha256, status: 'running' };
      result.items.push(value); save();
      const deadline = setTimeout(() => engine.dispose(), 180000);
      try {
        const answer = await engine.transcribe({ requestId: `audio-probe-${index}`, audioPath: source.audioPath, sha256: source.sha256, threads: 8 }, phase => {
          result.phase = phase; save();
        });
        value.totalMs = performance.now() - started;
        const environment = { ...answer.environment, runtimeLockSha256: result.config.runtimeLockSha256,
          effectiveComputeType: `${vulkan ? 'Vulkan GGUF' : 'CPU GGUF'} UD-Q4_K_XL + ${gpuAudio ? 'Vulkan' : 'CPU'} BF16 mmproj`,
          audioEncoderDevice: result.config.audioEncoderDevice };
        if (vulkan) {
          const text = fs.readFileSync(log.path, 'utf8');
          result.audioEncoderPlacement = audioEncoderPlacement(text, profile);
          const offload = [...text.matchAll(/offloaded\s+(\d+)\/(\d+)\s+layers to GPU/g)].at(-1);
          if (!offload || offload[1] !== offload[2] || Number(offload[1]) <= 0) throw Error('Full Vulkan layer offload not confirmed');
          result.layerOffload = { layers: Number(offload[1]), total: Number(offload[2]) };
        }
        Object.assign(value, answer, { environment, status: 'succeeded' });
      } catch (error) {
        Object.assign(value, { status: 'failed', error: error.message, totalMs: performance.now() - started });
        throw error;
      } finally {
        clearTimeout(deadline); save();
      }
      console.info(JSON.stringify({ index, status: value.status, cold: value.coldModel, totalMs: value.totalMs, inferenceMs: value.inferenceMs, text: value.text }));
    }
    result.phase = 'finished';
  } catch (error) {
    result.phase = 'failed'; result.error = error.message; throw error;
  } finally {
    engine.dispose();
    if (child && child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    if (log) await new Promise(resolve => log.end(resolve));
    save();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });

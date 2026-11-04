// Official 1.7B FP32 CPU; the existing adapter supplies cancellation/WAV checks.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { PythonTtsEngine } = require('../../dist-electron/electron/tts.cjs');
const root = path.resolve(__dirname, '../..');
const folder = path.join(root, 'audio-examples/qwen3-tts-1.7b-20261103');
const configFile = process.argv[2] ? path.resolve(root, process.argv[2]) : path.join(__dirname, 'benchmark-1.7b-cases.json');
if (!configFile.startsWith(root + path.sep)) throw new Error('Case file must stay in the project');
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');
const lockFile = path.join(__dirname, 'model-1.7b-lock.json');
if (config.repository !== 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice' || config.instruct !== null || config.maxNewTokens !== 1024) throw new Error('Unexpected research configuration');
for (const item of config.cases) {
  const original = JSON.parse(fs.readFileSync(path.join(root, item.source), 'utf8'));
  if (original.cases.find(row => row.id === item.id)?.text !== item.text) throw new Error('Comparison text changed');
}
fs.mkdirSync(folder, { recursive: true });
const engine = new PythonTtsEngine(root, folder, {
  timeoutMs: 1200000,
  launch(args) {
    args = [...args];
    args[args.indexOf('--model-dir') + 1] = path.join(root, '.models/qwen3-tts-1.7b-customvoice');
    args[args.indexOf('--lock-file') + 1] = lockFile;
    args.push('--repository', config.repository);
    return spawn(path.join(__dirname, '.venv/Scripts/python.exe'), args, {
      cwd: root, windowsHide: true, stdio: 'pipe',
      env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' }
    });
  }
});
const stop = () => { engine.dispose(); process.exitCode = 130; };
process.once('SIGINT', stop); process.once('SIGTERM', stop);
(async () => {
  try {
    for (const item of config.cases) for (const seed of item.seeds) {
      const id = `python-1.7b-${item.id}-s${seed}`;
      const output = path.join(folder, id + '.json');
      if (fs.existsSync(output)) {
        const saved = JSON.parse(fs.readFileSync(output, 'utf8'));
        if (!saved.valid || saved.configSha256 !== sha(fs.readFileSync(configFile)) || saved.environment.modelLockSha256 !== sha(fs.readFileSync(lockFile)) || saved.wav.sha256 !== sha(fs.readFileSync(path.join(root, saved.wav.path)))) throw new Error('Saved 1.7B result changed');
        console.log('RESUME ' + id); continue;
      }
      if (fs.existsSync(path.join(folder, id + '.wav'))) throw new Error('Orphan WAV: ' + id);
      console.log('START ' + id);
      const result = await engine.synthesize({ requestId: id, text: item.text, voice: config.voice, language: config.language, threads: config.threads, seed }, { phase: phase => console.log(id + ': ' + phase) });
      if (result.environment.repository !== config.repository || result.environment.finishReason !== 'eos') throw new Error('Unexpected model or missing EOS');
      const { wav, ...metadata } = result;
      const report = { id, engine: 'python-1.7b', case: item, text: item.text, seed, voice: config.voice,
        valid: true, ...metadata,
        wav: { path: path.relative(root, result.audioPath).split(path.sep).join('/'), sha256: result.sha256, durationSeconds: result.durationSeconds },
        textUtf8Sha256: sha(Buffer.from(item.text)), configSha256: sha(fs.readFileSync(configFile)),
        scriptSha256: sha(fs.readFileSync(__filename)), workerSha256: sha(fs.readFileSync(path.join(__dirname, 'worker.py'))),
        caveat: 'Official CPU FP32/SDPA; resident worker; default checkpoint sampling; no instruct or input normalization. Model load/first readiness separate from synthesis. No streaming TTFA measurement.' };
      fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      fs.writeFileSync(path.join(folder, id + '.txt'), item.text, { flag: 'wx' });
      console.log(JSON.stringify({ id, durationSeconds: result.durationSeconds, synthesisSeconds: result.timing.synthesisMs / 1000, realTimeFactor: result.timing.realTimeFactor, coldModel: result.coldModel }));
    }
  } finally { engine.dispose(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

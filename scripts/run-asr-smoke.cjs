// Real local model, isolated catalog, copies of an existing short WAV. No source files are changed.
const { spawn } = require('node:child_process');
const { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { RecordingCatalog } = require('../dist-electron/electron/catalog.cjs');
const { inspectWav } = require('../dist-electron/shared/wav.js');
const root = path.resolve(__dirname, '..');
const gigaam = process.argv.includes('--gigaam');
const qwen = process.argv.includes('--qwen');
const gemma = process.argv.includes('--gemma');
const profile = path.join(root, 'artifacts', `${gemma ? 'gemma' : qwen ? 'qwen' : gigaam ? 'gigaam' : 'asr'}-smoke-${Date.now()}`);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
function run(stage) {
  return new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [path.join(root, 'tests/electron-asr-smoke.cjs'), profile, stage], { env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`ASR smoke ${stage}: exit ${code}`)));
  });
}
(async () => {
  if (!existsSync(path.join(root, gemma ? '.models/gemma-4-e4b-qat/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf' : qwen ? '.models/qwen3-asr-0.6b/model.safetensors' : gigaam ? '.models/gigaam-v3-ctc-int8/v3_ctc.int8.onnx' : '.models/faster-whisper-small/model.bin'))) throw new Error('Prepare the real model first: see README');
  const sourceDir = process.argv.slice(2).find(arg => !['--gigaam','--qwen','--gemma'].includes(arg)) || path.join(process.env.APPDATA, 'aliasai', 'recordings');
  let activeFiles = null;
  const sourceDatabase = path.join(sourceDir, '..', 'catalog.sqlite');
  if (existsSync(sourceDatabase)) {
    const db = new DatabaseSync(sourceDatabase, { readOnly: true });
    try { activeFiles = new Set(db.prepare('SELECT wav_filename FROM recordings WHERE deleted_at IS NULL').all().map(row => row.wav_filename)); }
    finally { db.close(); }
  }
  const candidates = readdirSync(sourceDir).filter(name => (!activeFiles || activeFiles.has(name)) && name.endsWith('.wav') && existsSync(path.join(sourceDir, name.replace(/\.wav$/, '.json'))))
    .map(name => ({ name, duration: inspectWav(new Uint8Array(readFileSync(path.join(sourceDir, name)))).durationSeconds })).sort((a, b) => a.duration - b.duration);
  if (!candidates.length) throw new Error('Record at least one short WAV before the real ASR smoke test');
  const wav = readFileSync(path.join(sourceDir, candidates[0].name));
  const sourceManifest = path.join(sourceDir, candidates[0].name.replace(/\.wav$/, '.json'));
  const originalJson = readFileSync(sourceManifest);
  const raw = JSON.parse(originalJson.toString('utf8'));
  const metadata = Object.fromEntries(['schemaVersion','startedAt','stopReason','limitSeconds','microphoneLabel','requested','trackSettings','audioContextSampleRate'].map(key => [key, raw[key]]));
  mkdirSync(profile, { recursive: true });
  const catalog = await RecordingCatalog.open(profile);
  const verified = await catalog.save({ wav, metadata });
  catalog.update({ id: verified.id, expectedRevision: 0, word: 'Контроль', conditions: 'Изолированный тест ASR', referenceText: 'Ручной эталон — не менять.', referenceStatus: 'verified' });
  const draft = await catalog.save({ wav, metadata });
  catalog.close();
  writeFileSync(path.join(profile, 'fixture.json'), JSON.stringify({ verifiedId: verified.id, draftId: draft.id, model: gemma ? 'gemma4-e4b-no-thinking' : qwen ? 'qwen3-asr-0.6b' : gigaam ? 'gigaam-v3-ctc' : 'whisper-small' }));
  await run('recognize');
  await run('restart');
  assert.deepEqual(readFileSync(path.join(sourceDir, candidates[0].name)), wav);
  assert.deepEqual(readFileSync(sourceManifest), originalJson);
  console.info(`PASS: real source files unchanged. ASR smoke artifacts: ${profile}`);
})().catch(error => { console.error(error); process.exitCode = 1; });

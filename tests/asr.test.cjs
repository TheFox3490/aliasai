const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { RecordingCatalog } = require('../dist-electron/electron/catalog.cjs');
const { AsrManager } = require('../dist-electron/electron/asr.cjs');
const { encodeWav } = require('../dist-electron/shared/wav.js');
const root = path.resolve(__dirname, '..');
const revision = require('../ml/model-lock.json').revision;
const result = () => ({ text: 'Результат распознавания', modelLoadMs: 10, inferenceMs: 20, coldModel: false, environment: { test: true, modelRevision: revision }, segments: [] });
const gigaamRevision = require('../ml/gigaam-model-lock.json').revision;
const qwenRevision = require('../ml/qwen-model-lock.json').revision;

async function fixture() {
  const dir = path.join(root, 'artifacts', `asr-unit-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const catalog = await RecordingCatalog.open(dir);
  const sample = await catalog.save({ wav: new Uint8Array(encodeWav([new Float32Array(4800).fill(.1)], 48000)),
    metadata: { schemaVersion: 1, startedAt: new Date().toISOString(), stopReason: 'released', limitSeconds: 20,
      microphoneLabel: 'test', requested: { deviceId: 'test', noiseSuppression: false, echoCancellation: false, autoGainControl: false },
      trackSettings: { sampleRate: 48000 }, audioContextSampleRate: 48000 } });
  return { catalog, sample, dir };
}

test('model switching replaces the resident engine; configs/history stay separate and old Whisper identity is stable', async () => {
  const { catalog, sample } = await fixture();
  const created=[], disposed=[], seen=[];
  const manager=new AsrManager(catalog,root,model=>{
    created.push(model);return {transcribe:async input=>{seen.push(input);return {...result(),environment:{modelRevision:model==='gigaam-v3-ctc'?gigaamRevision:revision}};},dispose(){disposed.push(model);}};
  });
  try {
    const oldConfig={pipeline:'faster-whisper-small-cpu-v1',model:'small',repository:'Systran/faster-whisper-small',revision,device:'cpu',computeType:'int8',cpuThreads:8,language:'ru',beamSize:1,temperature:0,conditionOnPreviousText:false,vadFilter:false,timeoutMs:180000};
    assert.equal(JSON.stringify(manager.configuration(8)),JSON.stringify(oldConfig));
    for(const model of ['whisper-small','gigaam-v3-ctc','gigaam-v3-ctc','whisper-small'])assert.equal((await manager.transcribe(sample.id,8,model)).status,'succeeded');
    assert.deepEqual(created,['whisper-small','gigaam-v3-ctc','whisper-small']);
    assert.deepEqual(disposed,['whisper-small','gigaam-v3-ctc']);
    assert.equal(catalog.listAsr(sample.id).items.filter(r=>r.config.model==='gigaam-v3-ctc').length,2);
    assert.throws(()=>manager.transcribe(sample.id,8,'unknown'),/Неизвестная/);
    assert.throws(()=>manager.configuration(8,null),/Неизвестная/);
    assert.equal(catalog.listAsr(sample.id).total,4);
    for(const input of seen)assert.deepEqual(Object.keys(input).sort(),['audioPath','requestId','sha256','threads']);
  } finally {manager.dispose();catalog.close();}
});

test('Qwen FP32 runtime is separate, model selection is explicit, and stale runtime output is rejected', async () => {
  const {catalog,sample}=await fixture();let stale=false;const created=[];let manager;
  manager=new AsrManager(catalog,root,model=>{created.push(model);return {transcribe:async input=>{
    assert.deepEqual(Object.keys(input).sort(),['audioPath','requestId','sha256','threads']);
    return {...result(),environment:{modelRevision:qwenRevision,runtimeLockSha256:stale?'wrong':manager.configuration(input.threads,model).runtimeLockSha256}};
  },dispose(){}};});
  try {
    const good=await manager.transcribe(sample.id,8,'qwen3-asr-0.6b');assert.equal(good.status,'succeeded');
    assert.equal(good.config.computeType,'float32');assert.equal(good.config.context,'');assert.equal(good.config.maxNewTokens,256);assert.equal(good.config.doSample,false);
    assert.match(good.config.runtimeLockSha256,/^[a-f0-9]{64}$/);assert.equal(good.config.forcedAligner,false);
    stale=true;const bad=await manager.transcribe(sample.id,4,'qwen3-asr-0.6b');assert.equal(bad.status,'failed');assert.match(bad.error,/Окружение Qwen/);
    assert.deepEqual(created,['qwen3-asr-0.6b']);assert.equal(catalog.get(sample.id).referenceText,'');assert.equal(catalog.listAsr(sample.id).total,2);
  } finally {manager.dispose();catalog.close();}
});

test('Gemma modes replace the native engine and reject changed model/runtime manifests', async () => {
  const { catalog, sample } = await fixture(); const created = [], disposed = []; let corrupt = ''; let manager;
  manager = new AsrManager(catalog, root, model => {
    created.push(model); return { transcribe: async input => {
      const config = manager.configuration(input.threads, model);
      return { ...result(), environment: { modelRevision: config.revision, runtimeLockSha256: corrupt === 'runtime' ? 'bad' : config.runtimeLockSha256, modelLockSha256: corrupt === 'model' ? 'bad' : config.modelLockSha256 } };
    }, dispose() { disposed.push(model); } };
  });
  try {
    for (const model of ['gemma4-e4b-no-thinking', 'gemma4-e4b-no-thinking', 'gemma4-e4b-thinking']) {
      const run = await manager.transcribe(sample.id, 8, model); assert.equal(run.status, 'succeeded'); assert.equal(run.config.enableThinking, model === 'gemma4-e4b-thinking');
    }
    assert.deepEqual(created, ['gemma4-e4b-no-thinking', 'gemma4-e4b-thinking']); assert.deepEqual(disposed, ['gemma4-e4b-no-thinking']);
    for (const kind of ['runtime', 'model']) { corrupt = kind; const bad = await manager.transcribe(sample.id, 8, 'gemma4-e4b-thinking'); assert.equal(bad.status, 'failed'); assert.match(bad.error, /Файлы Gemma/); }
    assert.equal(catalog.get(sample.id).referenceText, '');
  } finally { manager.dispose(); catalog.close(); }
});

test('ASR runs are separate from verified references; only audio identity/settings reach the resident worker', async () => {
  const { catalog, sample } = await fixture();
  catalog.update({ id: sample.id, expectedRevision: 0, word: 'Секретный ответ', conditions: 'Шум', referenceText: 'Ручной эталон', referenceStatus: 'verified' });
  const seen = [];
  let created = 0;
  let mismatch = false;
  const manager = new AsrManager(catalog, root, () => { created++; return { transcribe: async input => { seen.push(input); const value = result(); if (mismatch) value.environment.modelRevision = 'wrong'; return value; }, dispose() {} }; });
  try {
    const first = await manager.transcribe(sample.id, 8);
    const next = await manager.transcribe(sample.id, 4);
    assert.equal(created, 1);
    assert.deepEqual(Object.keys(seen[0]).sort(), ['audioPath', 'requestId', 'sha256', 'threads']);
    assert.equal(first.referenceRevision, 1);
    assert.equal(first.status, 'succeeded');
    assert.equal(next.config.cpuThreads, 4);
    assert.equal(first.sourceSha256, catalog.get(sample.id).sha256);
    assert.equal(catalog.listAsr(sample.id).total, 2);
    assert.equal(catalog.get(sample.id).referenceText, 'Ручной эталон');
    assert.equal(catalog.get(sample.id).referenceStatus, 'verified');
    assert.equal(catalog.get(sample.id).revision, 1);
    mismatch = true;
    assert.equal((await manager.transcribe(sample.id, 8)).status, 'failed');
    assert.equal(catalog.get(sample.id).referenceText, 'Ручной эталон');
  } finally { manager.dispose(); catalog.close(); }
});

test('bad source and worker failures are persisted, and a failed worker is replaced on retry', async () => {
  const { catalog, sample } = await fixture();
  let count = 0;
  const manager = new AsrManager(catalog, root, () => { const attempt = ++count; return {
    transcribe: async () => { if (attempt === 1) throw new Error('Simulated inference failure'); return result(); }, dispose() {},
  }; });
  try {
    assert.equal((await manager.transcribe(sample.id, 8)).status, 'failed');
    assert.equal((await manager.transcribe(sample.id, 8)).status, 'succeeded');
    const bytes = await readFile(sample.wavPath); bytes[44] ^= 1; await writeFile(sample.wavPath, bytes);
    const bad = await manager.transcribe(sample.id, 8);
    assert.equal(bad.status, 'failed');
    assert.match(bad.error, /изменён/);
    assert.equal(catalog.listAsr(sample.id).total, 3);
    assert.equal(manager.status().busy, false);
  } finally { manager.dispose(); catalog.close(); }
});

test('cancellation is terminal, late output cannot overwrite it, and concurrent jobs are rejected', async () => {
  const { catalog, sample } = await fixture();
  let complete;
  const manager = new AsrManager(catalog, root, () => ({ transcribe: () => new Promise(resolve => { complete = resolve; }), dispose() {} }));
  try {
    const pending = manager.transcribe(sample.id, 8);
    while (!complete) await new Promise(resolve => setTimeout(resolve, 1));
    assert.throws(() => manager.transcribe(sample.id, 8), /Уже/);
    manager.stop();
    const cancelled = await pending;
    assert.equal(cancelled.status, 'cancelled');
    complete(result());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(catalog.asrRun(cancelled.id).status, 'cancelled');
    assert.equal(catalog.asrRun(cancelled.id).text, '');
  } finally { manager.dispose(); catalog.close(); }
});

test('timeout and app close preserve unsuccessful runs; stale running records recover as interrupted', async () => {
  const { catalog, sample } = await fixture();
  const engine = () => ({ transcribe: () => new Promise(() => {}), dispose() {} });
  let manager = new AsrManager(catalog, root, engine, 15);
  const timeout = await manager.transcribe(sample.id, 8);
  assert.equal(timeout.status, 'timeout');
  manager.dispose();
  manager = new AsrManager(catalog, root, engine);
  const pending = manager.transcribe(sample.id, 8);
  manager.dispose();
  assert.equal((await pending).status, 'interrupted');
  const stale = catalog.beginAsr(sample.id, timeout.config);
  manager = new AsrManager(catalog, root, engine);
  assert.equal(catalog.asrRun(stale.id).status, 'interrupted');
  assert.equal(catalog.listAsr(sample.id).total, 3);
  manager.dispose(); catalog.close();
});

test('schema v1 migrates without changing existing annotations or capture files', async () => {
  const { catalog, sample, dir } = await fixture();
  catalog.update({ id: sample.id, expectedRevision: 0, word: 'Слово', conditions: '', referenceText: 'Эталон', referenceStatus: 'verified' });
  const before = await readFile(sample.wavPath);
  catalog.close();
  const old = new DatabaseSync(path.join(dir, 'catalog.sqlite'));
  old.exec('DROP TABLE asr_runs; PRAGMA user_version=1;'); old.close();
  const migrated = await RecordingCatalog.open(dir);
  try {
    assert.equal(migrated.get(sample.id).referenceText, 'Эталон');
    assert.equal(migrated.listAsr(sample.id).total, 0);
    assert.deepEqual(await migrated.audio(sample.id), before);
    const config = { pipeline: 'faster-whisper-small-cpu-v1', model: 'small', repository: 'test', revision: 'test', device: 'cpu', computeType: 'int8', cpuThreads: 8, language: 'ru', beamSize: 1, temperature: 0, conditionOnPreviousText: false, vadFilter: false, timeoutMs: 1000 };
    const run = migrated.beginAsr(sample.id, config);
    const done = migrated.finishAsr(run.id, 'failed', 10, 'expected test failure');
    migrated.finishAsr(run.id, 'succeeded', 20, '', result());
    assert.equal(migrated.asrRun(done.id).status, 'failed');
  } finally { migrated.close(); }
});

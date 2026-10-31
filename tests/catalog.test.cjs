const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdir, readFile, writeFile, readdir, unlink } = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { RecordingCatalog } = require('../dist-electron/electron/catalog.cjs');
const { saveRecording } = require('../dist-electron/electron/recordings.cjs');
const { encodeWav } = require('../dist-electron/shared/wav.js');

async function fixture() {
  const dir = path.resolve(__dirname, `../artifacts/catalog-unit-${randomUUID()}`);
  await mkdir(path.join(dir, 'recordings'), { recursive: true });
  return dir;
}
function request() {
  return {
    wav: new Uint8Array(encodeWav([new Float32Array(4800).fill(0.2)], 48000)),
    metadata: { schemaVersion: 1, startedAt: new Date().toISOString(), stopReason: 'released', limitSeconds: 20,
      microphoneLabel: 'Тестовый микрофон', requested: { deviceId: 'test', noiseSuppression: false, echoCancellation: false, autoGainControl: false },
      trackSettings: { deviceId: 'test', sampleRate: 48000, channelCount: 1 }, audioContextSampleRate: 48000 },
  };
}
const annotation = (entry, extra = {}) => ({ id: entry.id, expectedRevision: entry.revision, word: '', conditions: '', referenceText: '', referenceStatus: 'draft', ...extra });

test('legacy import is idempotent; SQLite annotations survive reopening without changing the WAV/manifest', async () => {
  const dir = await fixture();
  const legacy = await saveRecording(path.join(dir, 'recordings'), request());
  const originalWav = await readFile(legacy.wavPath);
  const originalJson = await readFile(legacy.metadataPath);
  let catalog = await RecordingCatalog.open(dir);
  assert.equal(catalog.list().totalAll, 1);
  const before = catalog.get(legacy.id);
  const edited = catalog.update(annotation(before, { word: 'Снегирь', conditions: 'Шумная аудитория', referenceText: 'Это птица с красной грудкой.', referenceStatus: 'verified' }));
  assert.equal(edited.revision, 1);
  assert.equal(edited.sha256, before.sha256);
  catalog.close();
  catalog = await RecordingCatalog.open(dir);
  try {
    assert.equal(catalog.list().totalAll, 1);
    assert.equal(catalog.get(legacy.id).referenceText, 'Это птица с красной грудкой.');
    assert.equal(catalog.get(legacy.id).referenceStatus, 'verified');
    assert.deepEqual(await catalog.audio(legacy.id), originalWav);
    assert.deepEqual(await readFile(legacy.wavPath), originalWav);
    assert.deepEqual(await readFile(legacy.metadataPath), originalJson);
  } finally { catalog.close(); }
});

test('new saves are indexed; Russian search, literal punctuation, filters and pagination work', async () => {
  const catalog = await RecordingCatalog.open(await fixture());
  try {
    const a = await catalog.save(request());
    await catalog.save(request());
    await catalog.save(request());
    catalog.update(annotation(catalog.get(a.id), { word: "Снегирь'; DROP TABLE recordings; --", conditions: 'Шум 50%', referenceText: 'Русская речь', referenceStatus: 'verified' }));
    assert.equal(catalog.list({ query: 'СНЕГИРЬ' }).total, 1);
    assert.equal(catalog.list({ query: '%' }).total, 1);
    assert.equal(catalog.list({ status: 'verified' }).total, 1);
    assert.equal(catalog.list({ status: 'draft' }).total, 2);
    const first = catalog.list({ limit: 2 });
    const next = catalog.list({ limit: 2, offset: 2 });
    assert.equal(first.total, 3);
    assert.equal(first.items.length, 2);
    assert.equal(next.items.length, 1);
    assert.equal(new Set([...first.items, ...next.items].map(item => item.id)).size, 3);
    assert.throws(() => catalog.list({ limit: 201 }));
    assert.throws(() => catalog.list({ offset: -1 }));
  } finally { catalog.close(); }
});

test('annotation validation and revision conflicts preserve the last saved text', async () => {
  const dir = await fixture();
  const first = await RecordingCatalog.open(dir);
  const sample = await first.save(request());
  const second = await RecordingCatalog.open(dir);
  try {
    const stale = second.get(sample.id);
    assert.throws(() => first.update(annotation(stale, { referenceStatus: 'verified' })), /заполните/);
    assert.throws(() => first.update(annotation(stale, { word: 'x'.repeat(201) })));
    first.update(annotation(stale, { referenceText: 'Первый проверенный текст', referenceStatus: 'verified' }));
    assert.throws(() => second.update(annotation(stale, { referenceText: 'Устаревшая правка' })), /другом окне/);
    assert.equal(second.get(sample.id).referenceText, 'Первый проверенный текст');
    assert.throws(() => first.get('../catalog.sqlite'));
    await assert.rejects(first.audio('../../outside.wav'));
  } finally { second.close(); first.close(); }
});

test('invalid/missing legacy files are reported and preserved; changed WAV fails its content hash', async () => {
  const dir = await fixture();
  const good = await saveRecording(path.join(dir, 'recordings'), request());
  const missing = await saveRecording(path.join(dir, 'recordings'), request());
  await unlink(missing.wavPath);
  await writeFile(path.join(dir, 'recordings', 'broken.json'), '{broken');
  await writeFile(path.join(dir, 'recordings', 'orphan.wav'), request().wav);
  const catalog = await RecordingCatalog.open(dir);
  try {
    assert.equal(catalog.list().totalAll, 1);
    assert.equal(catalog.list().warnings.length, 3);
    assert.equal(await readFile(path.join(dir, 'recordings', 'broken.json'), 'utf8'), '{broken');
    const bytes = await readFile(good.wavPath);
    bytes[44] ^= 1;
    await writeFile(good.wavPath, bytes);
    await assert.rejects(catalog.audio(good.id), /изменён/);
  } finally { catalog.close(); }
});

test('failed SQLite insert rolls back only the new capture files', async () => {
  const dir = await fixture();
  const catalog = await RecordingCatalog.open(dir);
  await catalog.save(request());
  const before = (await readdir(catalog.directory)).sort();
  catalog.close();
  await assert.rejects(catalog.save(request()));
  assert.deepEqual((await readdir(catalog.directory)).sort(), before);
});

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

test('editing a session renames existing sources/search, preserves historical conditions, and persists across restart', async () => {
  const dir = await fixture(); let catalog = await RecordingCatalog.open(dir);
  const session = catalog.createSession({ name:'Утро', speaker:'Участник-Альфа', conditions:'Тишина' });
  const sample = await catalog.save({ ...request(), context:{ word:'Снегирь', sessionId:session.id } });
  const before = catalog.get(sample.id), wav = await readFile(sample.wavPath), manifest = await readFile(sample.metadataPath);
  const changed = catalog.updateSession({ id:session.id, expected:session, name:'Дом, утро', speaker:'Участник-Бета', conditions:'Разговоры', updateMatchingConditions:false });
  assert.equal(changed.updatedRecordings,0); assert.equal(changed.session.id,session.id); assert.equal(changed.session.createdAt,session.createdAt);
  const record=catalog.get(sample.id); assert.equal(record.sessionName,'Дом, утро'); assert.equal(record.speaker,'Участник-Бета'); assert.equal(record.conditions,'Тишина'); assert.equal(record.revision,before.revision);
  assert.equal(catalog.list({query:'ДОМ, УТРО'}).total,1); assert.equal(catalog.list({query:'Участник-Альфа'}).total,0);
  const next = await catalog.save({ ...request(), context:{word:'Река',sessionId:session.id} });
  assert.equal(catalog.get(next.id).conditions,'Разговоры');
  catalog.close();catalog=await RecordingCatalog.open(dir);
  try {
    assert.deepEqual(catalog.sessions()[0],changed.session);
    assert.equal(catalog.get(sample.id).conditions,'Тишина');assert.equal(catalog.get(sample.id).sha256,before.sha256);
    assert.deepEqual(await catalog.audio(sample.id),wav);assert.deepEqual(await readFile(sample.metadataPath),manifest);
  } finally { catalog.close(); }
});

test('session condition propagation is atomic, covers trash, preserves custom edits, and rejects stale or invalid updates', async () => {
  const catalog=await RecordingCatalog.open(await fixture());
  try {
    const session=catalog.createSession({name:'Зал',speaker:'А',conditions:'Шум'}), samples=[];
    for(let i=0;i<3;i++)samples.push(await catalog.save({...request(),context:{word:`слово ${i}`,sessionId:session.id}}));
    const custom=catalog.update(annotation(catalog.get(samples[1].id),{conditions:'Индивидуальные условия',referenceText:'Эталон',referenceStatus:'verified'}));
    const trashed=catalog.trash(samples[2].id,true), first=catalog.get(samples[0].id);
    const done=catalog.updateSession({id:session.id,expected:session,name:'Новый зал',speaker:'Б',conditions:'Тихо',updateMatchingConditions:true});
    assert.equal(done.updatedRecordings,2);
    assert.equal(catalog.get(first.id).conditions,'Тихо');assert.equal(catalog.get(first.id).revision,first.revision+1);
    assert.equal(catalog.get(trashed.id).conditions,'Тихо');assert.equal(catalog.get(trashed.id).deletedAt,trashed.deletedAt);
    assert.equal(catalog.list({trash:true,query:'НОВЫЙ ЗАЛ'}).total,1);
    assert.equal(catalog.get(custom.id).conditions,custom.conditions);assert.equal(catalog.get(custom.id).revision,custom.revision);assert.equal(catalog.get(custom.id).referenceText,'Эталон');
    assert.throws(()=>catalog.update(annotation(first)),/другом окне/);
    const snapshot=JSON.stringify({sessions:catalog.sessions(),records:catalog.db.prepare('SELECT * FROM recordings ORDER BY id').all()});
    assert.throws(()=>catalog.updateSession({id:session.id,expected:session,name:'Устаревшее',speaker:'C',conditions:'Плохой перезаписанный текст',updateMatchingConditions:true}),/уже изменена/);
    assert.equal(JSON.stringify({sessions:catalog.sessions(),records:catalog.db.prepare('SELECT * FROM recordings ORDER BY id').all()}),snapshot);
    assert.throws(()=>catalog.updateSession({id:session.id,expected:done.session,name:' ',speaker:'А',conditions:'',updateMatchingConditions:false}));
    assert.throws(()=>catalog.updateSession({id:'unknown',expected:done.session,name:'Имя',speaker:'А',conditions:'',updateMatchingConditions:false}),/не найдена/);
    assert.throws(()=>catalog.updateSession({id:session.id,expected:null,name:'Имя',speaker:'А',conditions:'',updateMatchingConditions:false}));
    assert.throws(()=>catalog.updateSession({id:session.id,expected:done.session,name:'Имя',speaker:'А',conditions:'',updateMatchingConditions:'yes'}));
  } finally { catalog.close(); }
});

test('session, unassigned, annotation, text, trash and pagination filters compose', async () => {
  const catalog=await RecordingCatalog.open(await fixture());
  try {
    const a=catalog.createSession({name:'Дом',speaker:'А',conditions:'Тишина'}),b=catalog.createSession({name:'Зал',speaker:'Б',conditions:'Шум'});
    const ids=[];for(const sid of [a.id,a.id,b.id,null,null])ids.push((await catalog.save({...request(),context:{word:'Птица',sessionId:sid}})).id);
    catalog.update(annotation(catalog.get(ids[0]),{word:'Птица',referenceText:'птица',referenceStatus:'verified'}));
    catalog.trash(ids[1],true);catalog.trash(ids[4],true);
    assert.equal(catalog.list({sessionId:a.id}).total,1);assert.equal(catalog.list({sessionId:a.id,status:'verified',query:'ПТИЦА'}).total,1);
    assert.equal(catalog.list({sessionId:b.id,status:'verified'}).total,0);
    assert.equal(catalog.list({sessionId:null}).items[0].id,ids[3]);
    assert.equal(catalog.list({sessionId:null,trash:true}).items[0].id,ids[4]);
    assert.equal(catalog.list({sessionId:a.id,trash:true,status:'draft'}).items[0].id,ids[1]);
    assert.equal(catalog.list({sessionId:'',limit:1,offset:1}).items.length,1);
    assert.equal(catalog.list({sessionId:undefined}).total,3);
    assert.throws(()=>catalog.list({sessionId:123}));
    assert.throws(()=>catalog.list({sessionId:'../invalid'}));
  } finally {catalog.close();}
});

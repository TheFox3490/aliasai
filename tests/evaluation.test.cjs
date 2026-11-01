const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdir, readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { RecordingCatalog } = require('../dist-electron/electron/catalog.cjs');
const { AsrManager } = require('../dist-electron/electron/asr.cjs');
const { EvaluationManager } = require('../dist-electron/electron/evaluation.cjs');
const { normalize, editCounts, scoreText, summarize } = require('../dist-electron/shared/evaluation.js');
const gigaamRevision=require('../ml/gigaam-model-lock.json').revision;
const qwenRevision=require('../ml/qwen-model-lock.json').revision;
const { encodeWav } = require('../dist-electron/shared/wav.js');
const root = path.resolve(__dirname, '..'), revision = require('../ml/model-lock.json').revision;
const request = () => ({ wav: new Uint8Array(encodeWav([new Float32Array(4800).fill(.1)], 48000)),
  metadata: { schemaVersion: 1, startedAt: new Date().toISOString(), stopReason: 'released', limitSeconds: 20,
    microphoneLabel: 'test', requested: { deviceId: 'test', noiseSuppression: false, echoCancellation: false, autoGainControl: false },
    trackSettings: { sampleRate: 48000 }, audioContextSampleRate: 48000 } });
const result = text => ({ text, modelLoadMs: 0, inferenceMs: 10, coldModel: false, environment: { modelRevision: revision }, segments: [] });
const wait = async predicate => { for (let i=0;i<500;i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 2)); } throw new Error('Timed out'); };
async function fixture() {
  const dir = path.join(root, 'artifacts', `evaluation-unit-${randomUUID()}`); await mkdir(dir, { recursive: true });
  const catalog = await RecordingCatalog.open(dir), ids = [];
  for (let i=0;i<3;i++) ids.push((await catalog.save(request())).id);
  const update = (id, text, status='verified') => { const source = catalog.get(id); return catalog.update({ ...source, id, expectedRevision: source.revision, referenceText: text, referenceStatus: status }); };
  return { dir, catalog, ids, update };
}

test('Russian normalization preserves numbers, fillers and negation; strict profile retains typography', () => {
  assert.equal(normalize(' Ёж, НУ... не ёлка! 2,5% — два. ', 'ru-basic-v1'), 'еж ну не елка 2,5% два');
  assert.equal(normalize('  Ёж,\n НУ! ', 'verbatim-v1'), 'Ёж, НУ!');
  assert.equal(normalize('слово—слово', 'ru-basic-v1'), 'слово слово');
  const compare = (ref, hyp) => scoreText({ referenceStatus:'verified', referenceText:ref }, hyp, 'ru-basic-v1').score;
  assert.equal(compare('Ёж!', 'еж').words.substitutions, 0);
  assert.equal(compare('2', 'два').words.substitutions, 1);
  assert.equal(compare('не надо', 'надо').words.deletions, 1);
  assert.equal(scoreText({ referenceStatus:'draft', referenceText:'текст' }, 'текст', 'ru-basic-v1').score, null);
  assert.equal(scoreText({ referenceStatus:'verified', referenceText:'!!!' }, '', 'ru-basic-v1').score, null);
  assert.equal(scoreText({ referenceStatus:'verified', referenceText:'это [неразборчиво]' }, 'это', 'ru-basic-v1').score, null);
});

test('alignment counts substitutions/deletions/insertions, empty hypotheses and corpus-weighted error rates', () => {
  assert.deepEqual(editCounts(['а','б','в'], ['а','г','в','д']), { substitutions:1, deletions:0, insertions:1, reference:3 });
  assert.deepEqual(editCounts(['а','б'], []), { substitutions:0, deletions:2, insertions:0, reference:2 });
  const items = [scoreText({ referenceStatus:'verified', referenceText:'а' }, 'а б в', 'ru-basic-v1'), scoreText({ referenceStatus:'verified', referenceText:'а б в г' }, 'а б в г', 'ru-basic-v1')]
    .map(value => ({ ...value, status:'completed', coldModel:false, totalMs:10 }));
  const summary = summarize({ items });
  assert.equal(summary.wer, 2/5); assert.equal(summary.scored, 2); assert.equal(summary.warm.p95, 10); assert.equal(summary.cold.median, null);
});

test('session context is saved before annotation; trash survives reimport and preserves all files/history', async () => {
  const { dir, catalog, ids } = await fixture();
  const session = catalog.createSession({ name:'Шумный зал', conditions:'Разговоры, 1 метр', speaker:'A' });
  const sample = await catalog.save({ ...request(), context:{ word:'Ёж', sessionId:session.id } });
  const source = catalog.get(sample.id), wav = await readFile(sample.wavPath), manifest = await readFile(sample.metadataPath);
  assert.equal(source.word, 'Ёж'); assert.equal(source.conditions, session.conditions); assert.equal(source.sessionName, session.name); assert.equal(source.speaker, 'A');
  assert.equal(catalog.list({ sessionId:session.id }).total, 1); assert.equal(catalog.list({ query:'ШУМНЫЙ ЗАЛ' }).total, 1);
  const manager = new AsrManager(catalog, root, () => ({ transcribe:async()=>result('еж'), dispose(){} }));
  const run = await manager.transcribe(sample.id, 8); manager.dispose();
  const files = await readdir(catalog.directory);
  await assert.rejects(catalog.save({ ...request(), context:{ word:'test', sessionId:'unknown' } }));
  assert.deepEqual(await readdir(catalog.directory), files);
  catalog.trash(sample.id, true); assert.equal(catalog.list().totalAll, ids.length); assert.equal(catalog.list({ trash:true }).total, 1);
  assert.throws(() => catalog.beginAsr(sample.id, run.config), /восстановите/);
  catalog.close();
  const reopened = await RecordingCatalog.open(dir);
  try {
    assert.equal(reopened.list({ trash:true }).total, 1); assert.equal(reopened.get(sample.id).revision, source.revision);
    assert.equal(reopened.asrRun(run.id).status, 'succeeded');
    reopened.trash(sample.id, false); assert.equal(reopened.list({ sessionId:session.id }).total, 1);
    assert.deepEqual(await reopened.audio(sample.id), wav); assert.deepEqual(await readFile(sample.metadataPath), manifest);
  } finally { reopened.close(); }
});

test('sequential batch freezes references and aggregates only verified samples, without sending labels to ASR', async () => {
  const { dir, catalog, ids, update } = await fixture(); update(ids[0], 'Ёж идет'); update(ids[1], 'он идет');
  let complete, seen = [], calls = 0;
  const manager = new AsrManager(catalog, root, () => ({ transcribe:input => {
    seen.push(input); calls++; return calls === 1 ? new Promise(resolve => { complete=resolve; }) : Promise.resolve(result('он идет'));
  }, dispose(){} }));
  const evaluation = new EvaluationManager(catalog, manager);
  const started = evaluation.start({ ids, profile:'ru-basic-v1', threads:8, mode:'new' });
  await wait(() => !!complete); assert.equal(evaluation.contains(ids[2]), true);
  assert.throws(() => evaluation.start({ ids, profile:'ru-basic-v1', threads:8, mode:'new' }));
  update(ids[0], 'Совершенно другой эталон'); complete(result('еж идёт'));
  await wait(() => !evaluation.status());
  const report = evaluation.get(started.id), summary = summarize(report);
  assert.equal(report.items[0].source.referenceText, 'Ёж идет'); assert.equal(report.items[0].source.revision, 1);
  assert.equal(summary.scored, 2); assert.equal(summary.selected, 3); assert.equal(summary.wer, 0);
  assert.match(report.items[2].reason, /не проверен/); assert.equal(report.items[2].status, 'completed');
  for (const input of seen) assert.deepEqual(Object.keys(input).sort(), ['audioPath','requestId','sha256','threads']);
  evaluation.dispose(); manager.dispose(); catalog.close();
  const reopened = await RecordingCatalog.open(dir), restartedAsr = new AsrManager(reopened, root), restarted = new EvaluationManager(reopened, restartedAsr);
  try { assert.deepEqual(restarted.get(started.id), report); } finally { restarted.dispose(); restartedAsr.dispose(); reopened.close(); }
});

test('model-specific latest and new batches never substitute another model; reports survive restart', async () => {
  const {catalog,dir,ids,update}=await fixture();update(ids[0],'эталон');
  const manager=new AsrManager(catalog,root,model=>({transcribe:async()=>({...result(model==='whisper-small'?'другой текст':'эталон'),environment:{modelRevision:model==='qwen3-asr-0.6b'?qwenRevision:model==='gigaam-v3-ctc'?gigaamRevision:revision,...(model==='qwen3-asr-0.6b'?{runtimeLockSha256:manager.configuration(8,model).runtimeLockSha256}:{})}}),dispose(){}}));
  const evaluation=new EvaluationManager(catalog,manager);
  let gigaReport,whisperReport,qwenReport;
  try {
    const whisper=await manager.transcribe(ids[0],8);
    const missing=evaluation.start({ids:[ids[0]],profile:'ru-basic-v1',threads:8,mode:'latest',model:'gigaam-v3-ctc'});await wait(()=>!evaluation.status());
    assert.equal(evaluation.get(missing.id).items[0].status,'skipped');
    const started=evaluation.start({ids:[ids[0]],profile:'ru-basic-v1',threads:8,mode:'new',model:'gigaam-v3-ctc'});await wait(()=>!evaluation.status());
    gigaReport=evaluation.get(started.id);assert.equal(summarize(gigaReport).wer,0);assert.equal(gigaReport.config.model,'gigaam-v3-ctc');
    assert.notEqual(gigaReport.items[0].runId,whisper.id);
    const old=evaluation.start({ids:[ids[0]],profile:'ru-basic-v1',threads:8,mode:'latest'});await wait(()=>!evaluation.status());
    whisperReport=evaluation.get(old.id);assert.equal(whisperReport.items[0].runId,whisper.id);assert.ok(summarize(whisperReport).wer>0);
    const missingQwen=evaluation.start({ids:[ids[0]],profile:'ru-basic-v1',threads:8,mode:'latest',model:'qwen3-asr-0.6b'});await wait(()=>!evaluation.status());
    assert.equal(evaluation.get(missingQwen.id).items[0].status,'skipped');
    const q=evaluation.start({ids:[ids[0]],profile:'ru-basic-v1',threads:8,mode:'new',model:'qwen3-asr-0.6b'});await wait(()=>!evaluation.status());
    qwenReport=evaluation.get(q.id);assert.equal(summarize(qwenReport).wer,0);assert.equal(qwenReport.config.computeType,'float32');
    assert.throws(()=>evaluation.start({ids,profile:'ru-basic-v1',threads:8,mode:'new',model:'__proto__'}),/Неизвестная/);
    assert.equal(catalog.get(ids[0]).referenceText,'эталон');
  } finally {evaluation.dispose();manager.dispose();catalog.close();}
  const reopened=await RecordingCatalog.open(dir), asr=new AsrManager(reopened,root), reports=new EvaluationManager(reopened,asr);
  try {assert.deepEqual(reports.get(gigaReport.id),gigaReport);assert.deepEqual(reports.get(whisperReport.id),whisperReport);assert.deepEqual(reports.get(qwenReport.id),qwenReport);}
  finally {reports.dispose();asr.dispose();reopened.close();}
});

test('Gemma thinking profiles have separate latest histories and survive restart', async () => {
  const { catalog, dir, ids, update } = await fixture(); update(ids[0], 'эталон'); let manager;
  manager = new AsrManager(catalog, root, model => ({ transcribe: async () => {
    const config = manager.configuration(8, model); return { ...result('эталон'), environment: { modelRevision: config.revision, runtimeLockSha256: config.runtimeLockSha256, modelLockSha256: config.modelLockSha256 } };
  }, dispose() {} }));
  const evaluation = new EvaluationManager(catalog, manager), saved = [];
  try {
    for (const model of ['gemma4-e4b-no-thinking', 'gemma4-e4b-thinking']) {
      const missing = evaluation.start({ ids: [ids[0]], profile: 'ru-basic-v1', threads: 8, mode: 'latest', model }); await wait(() => !evaluation.status()); assert.equal(evaluation.get(missing.id).items[0].status, 'skipped');
      const run = await manager.transcribe(ids[0], 8, model);
      const found = evaluation.start({ ids: [ids[0]], profile: 'ru-basic-v1', threads: 8, mode: 'latest', model }); await wait(() => !evaluation.status());
      const report = evaluation.get(found.id); assert.equal(report.items[0].runId, run.id); assert.equal(report.config.enableThinking, model === 'gemma4-e4b-thinking'); saved.push(report);
    }
    const off = evaluation.start({ ids: [ids[0]], profile: 'ru-basic-v1', threads: 8, mode: 'latest', model: 'gemma4-e4b-no-thinking' }); await wait(() => !evaluation.status()); assert.equal(evaluation.get(off.id).items[0].runId, saved[0].items[0].runId);
  } finally { evaluation.dispose(); manager.dispose(); catalog.close(); }
  const reopened = await RecordingCatalog.open(dir), asr = new AsrManager(reopened, root), reports = new EvaluationManager(reopened, asr);
  try { for (const report of saved) assert.deepEqual(reports.get(report.id), report); } finally { reports.dispose(); asr.dispose(); reopened.close(); }
});

test('latest mode includes the latest failed matching attempt, and reports missing settings explicitly', async () => {
  const { catalog, ids, update } = await fixture(); update(ids[0], 'эталон');
  let fail = false;
  const manager = new AsrManager(catalog, root, () => ({ transcribe:async()=>{ if(fail) throw new Error('expected failure'); return result('эталон'); }, dispose(){} }));
  const evaluation = new EvaluationManager(catalog, manager);
  try {
    await manager.transcribe(ids[0], 8); fail=true; const failed = await manager.transcribe(ids[0], 8);
    const report = evaluation.start({ ids, profile:'ru-basic-v1', threads:8, mode:'latest' }); await wait(() => !evaluation.status());
    const done = evaluation.get(report.id); assert.equal(done.items[0].runId, failed.id); assert.equal(done.items[0].status, 'failed'); assert.equal(done.items[1].status, 'skipped'); assert.equal(summarize(done).scored, 0);
    const mismatch = evaluation.start({ ids:[ids[0]], profile:'ru-basic-v1', threads:4, mode:'latest' }); await wait(() => !evaluation.status());
    assert.equal(evaluation.get(mismatch.id).items[0].status, 'skipped');
  } finally { evaluation.dispose(); manager.dispose(); catalog.close(); }
});

test('batch cancellation and shutdown are terminal; startup recovers unfinished reports', async () => {
  const { catalog, ids } = await fixture(); let complete;
  const manager = new AsrManager(catalog, root, () => ({ transcribe:()=>new Promise(resolve => { complete=resolve; }), dispose(){} }));
  const evaluation = new EvaluationManager(catalog, manager);
  try {
    const report = evaluation.start({ ids, profile:'ru-basic-v1', threads:8, mode:'new' }); await wait(() => !!complete);
    evaluation.cancel(); complete(result('late')); await new Promise(resolve => setImmediate(resolve));
    const done = evaluation.get(report.id); assert.equal(done.status, 'cancelled'); assert.ok(done.items.every(item => item.status==='cancelled'));
    assert.equal(catalog.asrRun(done.items[0].runId).status, 'cancelled');
    complete = null; const interrupted = evaluation.start({ ids, profile:'ru-basic-v1', threads:8, mode:'new' }); await wait(() => !!complete);
    evaluation.dispose(); assert.equal(evaluation.get(interrupted.id).status, 'interrupted');
    // Simulate a process crash leaving a durable report pending.
    const stale = { ...report, id:randomUUID(), status:'running' }; catalog.db.prepare('INSERT INTO evaluations VALUES (?,?,?)').run(stale.id, stale.createdAt, JSON.stringify(stale));
    const recovered = new EvaluationManager(catalog, manager); assert.equal(recovered.get(stale.id).status, 'interrupted'); recovered.dispose();
    assert.throws(() => evaluation.start({ ids:[ids[0],ids[0]], profile:'ru-basic-v1', threads:8, mode:'new' }));
  } finally { evaluation.dispose(); manager.dispose(); catalog.close(); }
});

test('schema 2 migration preserves annotations, WAV identity and previous ASR runs', async () => {
  const { dir, catalog, ids, update } = await fixture(); update(ids[0], 'старый эталон');
  const manager = new AsrManager(catalog, root, () => ({ transcribe:async()=>result('текст'), dispose(){} }));
  const run = await manager.transcribe(ids[0],8), source = catalog.get(ids[0]); manager.dispose(); catalog.close();
  const db = new DatabaseSync(path.join(dir,'catalog.sqlite'));
  db.exec('ALTER TABLE recordings DROP COLUMN session_id; ALTER TABLE recordings DROP COLUMN deleted_at; DROP TABLE recording_sessions; PRAGMA user_version=2;'); db.close();
  const reopened = await RecordingCatalog.open(dir);
  try { assert.equal(reopened.get(ids[0]).sha256, source.sha256); assert.equal(reopened.get(ids[0]).referenceText,'старый эталон'); assert.equal(reopened.asrRun(run.id).text, 'текст'); assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version,3); } finally { reopened.close(); }
});

test('editing a session leaves completed evaluation snapshots and ASR history unchanged', async () => {
  const {catalog,update}=await fixture();
  const session=catalog.createSession({name:'До правки',speaker:'А',conditions:'Шум'});
  const sample=await catalog.save({...request(),context:{word:'Слово',sessionId:session.id}});update(sample.id,'эталон');
  const manager=new AsrManager(catalog,root,()=>({transcribe:async()=>result('эталон'),dispose(){}}));
  const evaluation=new EvaluationManager(catalog,manager);
  try {
    const run=await manager.transcribe(sample.id,8);
    const started=evaluation.start({ids:[sample.id],profile:'ru-basic-v1',threads:8,mode:'latest'});await wait(()=>!evaluation.status());
    const report=evaluation.get(started.id);
    catalog.updateSession({id:session.id,expected:session,name:'После правки',speaker:'Б',conditions:'Тишина',updateMatchingConditions:true});
    assert.deepEqual(evaluation.get(started.id),report);assert.deepEqual(catalog.asrRun(run.id),run);
    assert.equal(report.items[0].source.sessionName,'До правки');assert.equal(report.items[0].source.conditions,'Шум');
    assert.equal(catalog.get(sample.id).sessionName,'После правки');assert.equal(catalog.get(sample.id).conditions,'Тишина');
  } finally {evaluation.dispose();manager.dispose();catalog.close();}
});

const { app } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const profile = process.argv[2];
const stage = process.argv[3];
const fixture = JSON.parse(readFileSync(path.join(profile, 'fixture.json'), 'utf8'));
app.setPath('userData', profile);
let win;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = code => win.webContents.executeJavaScript(code, true);
async function waitFor(code, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await js(code)) return; await sleep(70); }
  throw new Error(`Timeout: ${code}\n${await js('document.body.innerText')}`);
}
async function click(text) { await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`); }
async function chooseSample(id) {
  await js(`document.querySelector('[data-recording-id=${JSON.stringify(id)}]').click()`);
  await waitFor(`window.aliasAI.getRecording(${JSON.stringify(id)}).then(r=>document.querySelector('.annotation-heading')?.textContent.includes(r.durationSeconds.toFixed(2)))`);
  await sleep(150);
}
async function completed(id, total) {
  await waitFor(`window.aliasAI.listAsrRuns(${JSON.stringify(id)}).then(p=>p.total===${total}&&p.items[0].status!=='running')`);
  await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Распознать'&&!b.disabled)`);
  return js(`window.aliasAI.listAsrRuns(${JSON.stringify(id)}).then(p=>p.items[0])`);
}
app.on('browser-window-created', (_event, window) => {
  win = window;
  win.webContents.once('did-finish-load', () => run().catch(error => { console.error(error); app.exit(1); }));
});
async function run() {
  win.setTitle('AliasAI — автоматическая проверка реального ASR');
  await waitFor(`!!document.querySelector('audio')`);
  await click('Каталог');
  await waitFor(`document.querySelectorAll('[data-recording-id]').length===2`);
  await chooseSample(fixture.verifiedId);
  await waitFor(`document.querySelector('[aria-label="Объясняемое слово"]')?.value==='Контроль'`);
  await click('ASR');
  await waitFor(`!!document.querySelector('[aria-label="ASR-черновик"]')`);
  if (stage === 'restart') {
    const history = await js(`window.aliasAI.listAsrRuns(${JSON.stringify(fixture.verifiedId)})`);
    assert.equal(history.total, 4);
    assert.equal(history.items[0].status, 'failed');
    assert.ok(history.items.some(run => run.status === 'cancelled'));
    const success = history.items.find(run => run.status === 'succeeded');
    await js(`{const s=document.querySelector('[aria-label="История ASR"]');s.value=${JSON.stringify(success.id)};s.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await waitFor(`document.querySelector('[aria-label="ASR-черновик"]').value===${JSON.stringify(success.text)}`);
    assert.equal(await js('window.aliasAI.getAsrStatus().then(s=>s.busy)'), false);
    assert.equal(await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.verifiedId)}).then(r=>r.referenceText)`), 'Ручной эталон — не менять.');
    assert.equal(await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.draftId)}).then(r=>r.referenceStatus)`), 'draft');
    console.info('PASS: ASR successes, failures and cancelled runs survive a real Electron restart; references remain separate');
    app.exit(0); return;
  }

  await click('Распознать');
  const cold = await completed(fixture.verifiedId, 1);
  assert.equal(cold.status, 'succeeded', cold.error);
  assert.equal(cold.config.cpuThreads, 8);
  assert.equal(cold.coldModel, true);
  assert.equal(cold.environment.effectiveDecoding.initial_prompt, null);
  assert.equal(cold.environment.effectiveDecoding.hotwords, null);
  assert.ok(/[А-Яа-яЁё]/.test(cold.text), 'UTF-8 Russian result must cross the worker/IPC boundary intact');
  assert.equal(await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='В черновик').disabled`), true);
  await click('Распознать');
  const warm = await completed(fixture.verifiedId, 2);
  assert.equal(warm.status, 'succeeded', warm.error);
  assert.equal(warm.coldModel, false);
  assert.equal(warm.modelLoadMs, 0);
  console.info(`PASS: real CPU INT8 model → persisted UTF-8 draft; resident model reused. Cold total ${(cold.totalMs/1000).toFixed(2)}s, warm inference ${(warm.inferenceMs/1000).toFixed(2)}s`);

  await click('Распознать');
  await waitFor(`window.aliasAI.getAsrStatus().then(s=>s.busy)`);
  await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Остановить ASR')`);
  await click('Остановить ASR');
  assert.equal((await completed(fixture.verifiedId, 3)).status, 'cancelled');
  const record = await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.verifiedId)})`);
  const original = readFileSync(record.wavPath);
  const changed = Buffer.from(original); changed[44] ^= 1; writeFileSync(record.wavPath, changed);
  await click('Распознать');
  const failed = await completed(fixture.verifiedId, 4);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /изменён/);
  writeFileSync(record.wavPath, original);
  console.info('PASS: cancellation and source-integrity failure are retained in the run history');

  await chooseSample(fixture.draftId);
  await waitFor(`document.querySelector('[aria-label="История ASR"]')?.options.length===1 && document.querySelector('[aria-label="История ASR"]').options[0].value===''`);
  await click('Распознать');
  const draft = await completed(fixture.draftId, 1);
  assert.equal(draft.status, 'succeeded', draft.error);
  await click('В черновик');
  await waitFor(`document.querySelector('[aria-label="Эталонная расшифровка"]')?.value===${JSON.stringify(draft.text)}`);
  await waitFor(`window.aliasAI.getRecording(${JSON.stringify(fixture.draftId)}).then(r=>r.referenceText===${JSON.stringify(draft.text)}&&r.referenceStatus==='draft')`);
  assert.equal(await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.verifiedId)}).then(r=>r.referenceText)`), 'Ручной эталон — не менять.');
  console.info('PASS: explicit copy fills only an empty reference and keeps its status draft; verified reference is unchanged');

  await click('ASR');
  await waitFor(`!!document.querySelector('[aria-label="ASR-черновик"]')`);
  win.setContentSize(700, 560); await sleep(150);
  const layout = await js(`(()=>({outside:Array.from(document.querySelectorAll('button,select,input,textarea,audio')).filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.height&&(r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1)}).map(e=>e.getAttribute('aria-label')||e.textContent),height:document.body.scrollHeight,viewport:innerHeight}))()`);
  assert.deepEqual(layout.outside, [], JSON.stringify(layout));
  assert.equal(layout.height, layout.viewport);
  writeFileSync(path.join(profile, 'asr-minimum.png'), (await win.webContents.capturePage()).toPNG());
  console.info('PASS: ASR controls/history/output/player fit the minimum window without page scrolling');
  win.close();
}
setTimeout(() => { console.error('Real ASR smoke timed out'); app.exit(1); }, 120000).unref();
require('../dist-electron/electron/main.cjs');

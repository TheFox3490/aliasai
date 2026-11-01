const { app } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const profile = process.argv[2];
const stage = process.argv[3];
const fixture = JSON.parse(readFileSync(path.join(profile, 'fixture.json'), 'utf8'));
const model = fixture.model ?? 'whisper-small';
const gemma = model.startsWith('gemma4-');
async function select(label,value) { await js(`{const s=document.querySelector('[aria-label=${JSON.stringify(label)}]');s.value=${JSON.stringify(value)};s.dispatchEvent(new Event('change',{bubbles:true}));}`); await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))'); }
app.setPath('userData', profile);
let win;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = code => win.webContents.executeJavaScript(code, true).catch(error => { console.error('Renderer script failed:',code); throw error; });
async function waitFor(code, timeout = 180000) {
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
  await select('Модель ASR', model);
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
  if(model==='whisper-small')assert.equal(cold.environment.effectiveDecoding.initial_prompt, null);
  else if(model==='gigaam-v3-ctc'){assert.equal(cold.config.model,model);assert.equal(cold.environment.effectiveDecoding.decoder,'ctc-greedy');assert.deepEqual(cold.environment.providers,['CPUExecutionProvider']);}
  else if(gemma) {assert.equal(cold.config.model,model);assert.equal(cold.config.contextSize,65536);assert.equal(cold.environment.enableThinking,false);assert.equal(cold.environment.thinkingTemplateVerified,true);assert.equal(cold.environment.runtimeLockSha256,cold.config.runtimeLockSha256);assert.equal(cold.environment.modelLockSha256,cold.config.modelLockSha256);assert.equal(cold.environment.serverTimings.cache_n,0);assert.ok(cold.environment.usage.completion_tokens>0);assert.equal(cold.environment.reasoningCharacters,0);}
  else {assert.equal(cold.config.model,model);assert.equal(cold.config.computeType,'float32');assert.equal(cold.environment.effectiveDevice,'cpu');assert.equal(cold.environment.effectiveDecoding.context,'');assert.equal(cold.environment.runtimeLockSha256,cold.config.runtimeLockSha256);assert.ok(cold.environment.generatedTokens>0&&cold.environment.generatedTokens<=256);}
  if(!gemma)assert.equal(cold.environment.effectiveDecoding.hotwords, null);
  assert.ok(/[А-Яа-яЁё]/.test(cold.text), 'UTF-8 Russian result must cross the worker/IPC boundary intact');
  assert.equal(await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='В черновик').disabled`), true);
  await click('Распознать');
  const warm = await completed(fixture.verifiedId, 2);
  assert.equal(warm.status, 'succeeded', warm.error);
  assert.equal(warm.coldModel, false);
  assert.equal(warm.modelLoadMs, 0);
  console.info(`PASS: real CPU ${cold.config.computeType} model → persisted UTF-8 draft; resident model reused. Cold total ${(cold.totalMs/1000).toFixed(2)}s, warm inference ${(warm.inferenceMs/1000).toFixed(2)}s`);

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
  if(model!=='whisper-small') {
    // The explicit draft-copy remounts the ASR panel; test both real engine switches.
    await select('Модель ASR','whisper-small');await click('Распознать');
    const whisper=await completed(fixture.draftId,2);assert.equal(whisper.status,'succeeded',whisper.error);assert.equal(whisper.config.model,'small');
    await select('Модель ASR',model);await click('Распознать');
    const back=await completed(fixture.draftId,3);assert.equal(back.status,'succeeded',back.error);assert.equal(back.config.model,model);assert.equal(back.coldModel,true);
    if(gemma) {
      await select('Модель ASR','gemma4-e4b-thinking');await click('Распознать');
      const thinking=await completed(fixture.draftId,4);assert.equal(thinking.status,'succeeded',thinking.error);assert.equal(thinking.config.enableThinking,true);assert.equal(thinking.environment.enableThinking,true);assert.equal(thinking.environment.thinkingTemplateVerified,true);assert.equal(thinking.coldModel,true);assert.ok(!/<think>|<\|channel>/.test(thinking.text));
      writeFileSync(path.join(profile,'thinking-result.json'),JSON.stringify(thinking,null,2));
      console.info('PASS: actual thinking profile uses its verified template and persists a separate final transcript');
    }
    const options=await js(`document.querySelector('[aria-label="История ASR"]').textContent`);assert.match(options,gemma?/Gemma/:model==='gigaam-v3-ctc'?/GigaAM/:/Qwen/);assert.match(options,/Whisper/);
    await click('Оценка');await waitFor(`document.querySelectorAll('.evaluation-candidate').length===2`);
    await click('Выбрать загруженные');await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Начать (2)'&&!b.disabled)`);
    await select('Модель оценки',model);await select('Режим оценки','latest');await click('Начать (2)');
    await waitFor(`window.aliasAI.getEvaluationStatus().then(id=>!id)`);
    await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Начать (2)'&&!b.disabled)`);
    const g=await js(`window.aliasAI.listEvaluations().then(r=>window.aliasAI.getEvaluation(r[0].id))`);
    assert.equal(g.config.model,model);assert.equal(g.items.find(i=>i.source.id===fixture.verifiedId).status,'failed');
    await select('Модель оценки','whisper-small');await click('Начать (2)');await waitFor(`window.aliasAI.getEvaluationStatus().then(id=>!id)`);
    await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Начать (2)'&&!b.disabled)`);
    const w=await js(`window.aliasAI.listEvaluations().then(r=>window.aliasAI.getEvaluation(r[0].id))`);
    assert.equal(w.config.model,'small');assert.equal(w.items.find(i=>i.source.id===fixture.verifiedId).status,'skipped');
    await sleep(1200);
    const fit=await js(`(()=>{const dock=document.querySelector('[data-playback-dock]').getBoundingClientRect();return {h:innerHeight,body:document.body.scrollHeight,outside:Array.from(document.querySelectorAll('.evaluation-panel select,.evaluation-panel button,.evaluation-panel textarea,.evaluation-results')).filter(e=>!e.parentElement.closest('.evaluation-results')).filter(e=>e.getBoundingClientRect().bottom>dock.top+1).map(e=>e.getAttribute('aria-label')||e.textContent)};})()`);
    assert.equal(fit.h,fit.body);assert.deepEqual(fit.outside,[],JSON.stringify(fit));
    writeFileSync(path.join(profile,'evaluation-models-minimum.png'),(await win.webContents.capturePage()).toPNG());
    console.info(`PASS: real ${model}→Whisper→${model} switching, labeled history, isolated latest batches and minimum evaluation layout`);
  }
  win.close();
}
setTimeout(() => { console.error('Real ASR smoke timed out'); app.exit(1); }, gemma?600000:model==='qwen3-asr-0.6b'?360000:120000).unref();
require('../dist-electron/electron/main.cjs');

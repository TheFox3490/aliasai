const { app } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const profile = process.argv[2], stage = process.argv[3], fixture = JSON.parse(readFileSync(path.join(profile,'fixture.json')));
app.setPath('userData',profile);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture',path.join(profile,'input.wav'));
let win;
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const js = code=>win.webContents.executeJavaScript(code,true);
async function waitFor(code, timeout=45000) { const end=Date.now()+timeout; while(Date.now()<end) { if(await js(code)) return; await sleep(60); } throw new Error(`Timeout: ${code}\n${await js('document.body.innerText')}`); }
async function click(text) { await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)} || b.getAttribute('aria-label')===${JSON.stringify(text)}).click()`); }
async function input(label,value) { await js(`{const e=document.querySelector('[aria-label=${JSON.stringify(label)}]');const p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));}`); }
async function choose(label,value) { await js(`{const e=document.querySelector('select[aria-label=${JSON.stringify(label)}]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));}`); }
async function layout(name) {
  win.setContentSize(700,560); await sleep(150);
  const result=await js(`(()=>{const dock=document.querySelector('[data-playback-dock]').getBoundingClientRect();return {width:innerWidth,height:innerHeight,body:document.body.scrollHeight,outside:Array.from(document.querySelectorAll('.workspace input,.workspace select,.workspace textarea,.workspace button,.catalog-list,.evaluation-results')).filter(e=>{if(e.parentElement.closest('.catalog-list,.evaluation-results'))return false;const r=e.getBoundingClientRect();return r.width&&r.height&&(r.left<0||r.top<46||r.right>innerWidth+1||r.bottom>dock.top+1)}).map(e=>e.getAttribute('aria-label')||e.textContent)};})()`);
  assert.equal(result.body,result.height); assert.deepEqual(result.outside,[],JSON.stringify(result));
  writeFileSync(path.join(profile,`${name}-minimum.png`),(await win.webContents.capturePage()).toPNG());
  console.info(`PASS: ${name} fits ${result.width}×${result.height}; controls do not overlap dock`);
}
app.on('browser-window-created',(_event,window)=>{ win=window; win.webContents.once('did-finish-load',()=>run().catch(error=>{console.error(error);app.exit(1);})); });
async function run() {
  win.setTitle('AliasAI — проверка сессий, корзины и оценки');
  await waitFor(`!!document.querySelector('[data-take-step]')`);
  if(stage==='restart') {
    const state=JSON.parse(readFileSync(path.join(profile,'state.json')));
    assert.equal((await js('window.aliasAI.listSessions()'))[0].name,'Шумный зал');
    assert.equal(await js(`document.querySelector('[aria-label="Сессия записи"]').value`),state.sessionId);
    assert.equal((await js('window.aliasAI.listRecordings({trash:true})')).total,0);
    assert.equal((await js('window.aliasAI.listRecordings()')).totalAll,3);
    const report=await js(`window.aliasAI.getEvaluation(${JSON.stringify(state.reportId)})`);
    assert.equal(report.status,'completed'); assert.equal(report.items.length,2); assert.equal(report.items[0].source.referenceText,'Тестовый эталон, не измерение качества.');
    assert.equal(report.items[0].score!==null,true);
    await click('Оценка'); await waitFor(`!!document.querySelector('[aria-label="Эталон в отчёте"]')`);
    assert.equal(await js(`document.querySelector('[aria-label="Эталон в отчёте"]').value`),'Тестовый эталон, не измерение качества.');
    console.info('PASS: actual restart preserves sessions, restored samples, report history and frozen references'); app.exit(0);return;
  }
  await click('Новая'); await waitFor(`!!document.querySelector('dialog[open]')`);
  await input('Название сессии','Шумный зал'); await input('Говорящий','А'); await input('Общие условия','Разговоры, один метр');
  await click('Создать сессию'); await waitFor(`!document.querySelector('dialog')`);
  const sessionId=await js(`document.querySelector('[aria-label="Сессия записи"]').value`);
  await input('Слово до записи','Проверка до записи'); await click('Включить микрофон');
  await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Готов к записи'&&!b.disabled)`);
  await click('Готов к записи');await waitFor(`!!document.querySelector('[data-ptt]')`);
  await layout('record');
  await js(`{const e=document.querySelector('[aria-label="Клавиша разговора"]');e.value='F8';e.dispatchEvent(new Event('change',{bubbles:true}));}`);await js('document.activeElement?.blur()'); win.webContents.sendInputEvent({type:'keyDown',keyCode:'F8'});
  await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);
  assert.equal(await js(`!!document.querySelector('[aria-label="Слово до записи"]')`),false);
  assert.equal(await js(`document.querySelector('.take-context-summary').textContent.includes('Проверка до записи')`),true);
  await sleep(700);win.webContents.sendInputEvent({type:'keyUp',keyCode:'F8'});
  await waitFor(`document.querySelector('[data-take-step]')?.getAttribute('data-take-step')==='review'`);
  assert.equal((await js('window.aliasAI.listRecordings()')).totalAll,2);
  await click('Сохранить запись');await waitFor(`document.querySelector('[data-take-step]')?.getAttribute('data-take-step')==='saved'`);
  await waitFor(`window.aliasAI.listRecordings().then(p=>p.totalAll===3)`);await click('Выключить микрофон');
  const recorded=(await js(`window.aliasAI.listRecordings({sessionId:${JSON.stringify(sessionId)}})`)).items[0];
  assert.equal(recorded.word,'Проверка до записи');assert.equal(recorded.conditions,'Разговоры, один метр');assert.equal(recorded.speaker,'А');
  await click('Каталог');await waitFor(`document.querySelector('[aria-label="Объясняемое слово"]')?.value==='Проверка до записи'`);
  assert.equal(await js(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Сохранить')`),false);
  await input('Эталонная расшифровка','Черновая разметка');await waitFor(`window.aliasAI.getRecording(${JSON.stringify(recorded.id)}).then(r=>r.referenceText==='Черновая разметка')`);
  const before=await js(`window.aliasAI.readRecordingAudio(${JSON.stringify(recorded.id)}).then(b=>Array.from(b))`);
  await click('Переместить в корзину');await waitFor(`!!document.querySelector('dialog[open]')`);await click('Переместить');
  await waitFor(`!document.querySelector('dialog') && window.aliasAI.listRecordings().then(p=>p.totalAll===2)`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false' && Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Корзина (1)')`);
  await click('Корзина (1)');await waitFor(`!!document.querySelector('button[aria-label="Восстановить запись"]')`);
  assert.equal(await js(`document.querySelector('[aria-label="Эталонная расшифровка"]').matches(':disabled')`),true);
  await click('Восстановить запись');await waitFor(`!!document.querySelector('dialog[open]')`);await click('Восстановить');
  await waitFor(`!document.querySelector('dialog') && window.aliasAI.listRecordings().then(p=>p.totalAll===3)`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'`);
  assert.equal((await js(`window.aliasAI.getRecording(${JSON.stringify(recorded.id)})`)).referenceText,'Черновая разметка');
  assert.deepEqual(await js(`window.aliasAI.readRecordingAudio(${JSON.stringify(recorded.id)}).then(b=>Array.from(b))`),before);
  // Nav tab is first matching button; the second Catalog button changes the trash scope.
  await js(`Array.from(document.querySelectorAll('[aria-label="Раздел каталога"] button'))[0].click()`);
  await waitFor(`document.querySelectorAll('[data-recording-id]').length===3`);await layout('catalog');
  console.info('PASS: pre-record session/word → review and explicit save → reversible trash → identical WAV and annotation');
  await click('Оценка');await waitFor(`document.querySelectorAll('.evaluation-candidate').length===3`);
  for(const id of fixture.ids) await js(`document.querySelector('input[aria-label="Оценить Контроль ${fixture.ids.indexOf(id)+1}"]').click()`);
  await click('Начать (2)');await waitFor('window.aliasAI.getEvaluationStatus().then(Boolean)');
  const reportId=await js('window.aliasAI.getEvaluationStatus()');
  assert.equal(await js(`window.aliasAI.transcribeRecording(${JSON.stringify(fixture.ids[0])},8).then(()=>false,()=>true)`),true);
  assert.equal(await js(`window.aliasAI.trashRecording(${JSON.stringify(fixture.ids[1])},true).then(()=>false,()=>true)`),true);
  await waitFor(`window.aliasAI.getEvaluation(${JSON.stringify(reportId)}).then(r=>r.status==='completed')`,90000);
  const report=await js(`window.aliasAI.getEvaluation(${JSON.stringify(reportId)})`);
  await waitFor(`document.querySelector('.recording-path')?.textContent.includes(${JSON.stringify(fixture.ids[0])})`);
  await waitFor(`document.querySelector('audio').readyState>=1`);
  const duration=await js(`document.querySelector('audio').duration`);
  assert.ok(Math.abs(duration-fixture.duration)<.001,`Playback duration ${duration} must match copied source ${fixture.duration}`);
  assert.ok(report.items.every(item=>item.status==='completed'&&item.score&&item.runId));
  const runs=await js(`Promise.all(${JSON.stringify(fixture.ids)}.map(id=>window.aliasAI.listAsrRuns(id).then(p=>p.items[0])))`);
  assert.equal(runs[0].coldModel,true);assert.equal(runs[1].coldModel,false);
  assert.ok(runs.every(run=>run.environment.effectiveDecoding.initial_prompt===null&&run.environment.effectiveDecoding.hotwords===null));
  await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.ids[0])}).then(r=>window.aliasAI.updateAnnotation({...r,id:r.id,expectedRevision:r.revision,referenceText:'Новый эталон после отчёта'}))`);
  assert.equal((await js(`window.aliasAI.getEvaluation(${JSON.stringify(reportId)})`)).items[0].source.referenceText,'Тестовый эталон, не измерение качества.');
  await waitFor(`document.querySelector('.evaluation-summary')?.textContent.includes('оценено 2/2')`);await layout('evaluation');
  await js(`document.querySelector('.evaluation-row').click()`);await waitFor(`!!document.querySelector('audio')`);
  writeFileSync(path.join(profile,'state.json'),JSON.stringify({reportId,sessionId}));
  console.info(`PASS: real sequential Whisper batch cold/warm → WER/CER → frozen references; times ${runs.map(run=>run.totalMs.toFixed(0)).join('/')} ms (fixture references, no quality claim)`);
  app.exit(0);
}
setTimeout(()=>{console.error('Workflow smoke timed out');app.exit(1);},120000).unref();
require('../dist-electron/electron/main.cjs');

const {app}=require('electron');
const {readFileSync,writeFileSync}=require('node:fs');
const path=require('node:path'),assert=require('node:assert/strict');
const profile=process.argv[2],stage=process.argv[3],fixture=JSON.parse(readFileSync(path.join(profile,'fixture.json')));
app.setPath('userData',profile);app.commandLine.appendSwitch('use-fake-device-for-media-stream');app.commandLine.appendSwitch('use-file-for-fake-audio-capture',path.join(profile,'input.wav'));
let win;const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));const js=code=>win.webContents.executeJavaScript(code,true);
async function waitFor(code,timeout=12000){const end=Date.now()+timeout;while(Date.now()<end){if(await js(code))return;await sleep(40);}throw Error(`Timeout: ${code}\n${await js('document.body.innerText')}`);}
async function click(text){await js(`Array.from((document.querySelector('dialog[open]')||document).querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}).click()`);}
async function input(label,value){await js(`{const e=(document.querySelector('dialog[open]')||document).querySelector('[aria-label=${JSON.stringify(label)}]');const p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));}`);}
async function choose(label,value){await js(`{const e=document.querySelector('select[aria-label=${JSON.stringify(label)}]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));}`);}
async function opened(){await waitFor(`!!document.querySelector('dialog[open][aria-label="Редактирование сессии"]')`);}
async function closed(){await waitFor(`!document.querySelector('dialog')`);}
const session=()=>js(`window.aliasAI.listSessions().then(items=>items.find(item=>item.id===${JSON.stringify(fixture.session.id)}))`);
async function snapshot(name){await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');const layout=await js(`(()=>{const e=document.querySelector('dialog[open]')||document.querySelector('[data-recording-pane]'),r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:innerHeight,body:document.body.scrollHeight};})()`);assert.ok(layout.top>=0&&layout.bottom<=layout.height+1,JSON.stringify(layout));assert.equal(layout.body,layout.height);writeFileSync(path.join(profile,`${name}.png`),(await win.webContents.capturePage()).toPNG());}
app.on('browser-window-created',(_event,window)=>{win=window;win.webContents.once('did-finish-load',()=>run().catch(error=>{console.error(error);app.exit(1);}));});
async function run(){
  win.setTitle('AliasAI — проверка редактирования сессии');await waitFor(`!!document.querySelector('[data-take-step]')`);
  if(stage==='restart'){
    const state=JSON.parse(readFileSync(path.join(profile,'state.json'))),saved=await session();
    assert.equal(saved.name,'Друг • аудитория');assert.equal(saved.speaker,'Алексей');assert.equal(saved.conditions,'Шум переговоров');assert.equal(saved.id,fixture.session.id);
    await waitFor(`document.querySelector('[aria-label="Сессия записи"]').selectedOptions[0].textContent==='Друг • аудитория'`);
    assert.equal((await js(`window.aliasAI.getRecording(${JSON.stringify(state.newId)})`)).conditions,'Шум переговоров');
    assert.equal((await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.sources[0].id)})`)).conditions,'Тишина');
    assert.equal((await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.sources[1].id)})`)).conditions,'Индивидуальные условия');
    console.info('PASS: real restart preserves session edits, original session ID, historical/custom conditions and selected session');app.exit(0);return;
  }
  win.setContentSize(700,560);await sleep(100);
  assert.equal(await js(`document.querySelector('button[aria-label="Редактировать сессию"]').disabled`),true);
  await click('Новая');await waitFor(`!!document.querySelector('dialog[open][aria-label="Новая сессия"]')`);
  await input('Название сессии','Проверка создания');await input('Говорящий','Новый участник');await input('Общие условия','Новая комната');await click('Создать сессию');await closed();
  assert.equal((await js(`window.aliasAI.listSessions()`)).length,3);
  assert.equal(await js(`document.querySelector('[aria-label="Сессия записи"]').selectedOptions[0].textContent`),'Проверка создания');
  await choose('Сессия записи',fixture.session.id);await input('Слово до записи','Не менять это слово');
  await snapshot('session-controls-minimum');await click('Редактировать сессию');await opened();
  assert.equal(await js(`document.querySelector('[aria-label="Название сессии"]').value`),fixture.session.name);
  await input('Название сессии','Отмена правки');await click('Отмена');await closed();assert.equal((await session()).name,fixture.session.name);
  await click('Редактировать сессию');await opened();win.focus();win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await closed();
  await click('Редактировать сессию');await opened();await input('Название сессии',' ');await click('Сохранить изменения');
  await waitFor(`!!document.querySelector('dialog [role="alert"]')`);assert.equal((await session()).name,fixture.session.name);
  await input('Название сессии','Друг • вентилятор');await input('Говорящий','Алексей');await input('Общие условия','Вентилятор');
  assert.equal(await js(`document.querySelector('[aria-label="Обновить общие условия существующих записей"]').checked`),false);
  await snapshot('session-editor-minimum');await click('Сохранить изменения');await closed();
  assert.equal((await session()).name,'Друг • вентилятор');assert.equal((await session()).speaker,'Алексей');
  assert.equal(await js(`document.querySelector('[aria-label="Слово до записи"]').value`),'Не менять это слово');
  assert.equal(await js(`document.querySelector('[aria-label="Сессия записи"]').value`),fixture.session.id);
  const first=await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.sources[0].id)})`);assert.equal(first.conditions,'Тишина');assert.equal(first.sessionName,'Друг • вентилятор');assert.equal(first.speaker,'Алексей');
  const other=await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.sources[3].id)})`);assert.equal(other.sessionName,fixture.other.name);assert.equal(other.conditions,fixture.other.conditions);
  console.info('PASS: pencil opens prefilled editor; Cancel/Escape/invalid name preserve data; rename/speaker update without changing the current word or historical conditions');

  await input('Слово до записи','Новая запись');await click('Включить микрофон');await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Готов к записи'&&!b.disabled)`);await click('Готов к записи');
  await waitFor(`!!document.querySelector('[data-ptt]')`);await js(`{const e=document.querySelector('[aria-label="Клавиша разговора"]');e.value='F8';e.dispatchEvent(new Event('change',{bubbles:true}));}`);await js('document.activeElement?.blur()');win.focus();win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'F8'});await sleep(700);win.webContents.sendInputEvent({type:'keyUp',keyCode:'F8'});
  await waitFor(`document.querySelector('[data-take-step]').getAttribute('data-take-step')==='review'`);await click('Сохранить запись');await waitFor(`document.querySelector('[data-take-step]').getAttribute('data-take-step')==='saved'`);
  const added=(await js(`window.aliasAI.listRecordings({query:'Новая запись'})`)).items[0];assert.equal(added.conditions,'Вентилятор');assert.equal(added.sessionId,fixture.session.id);
  await click('Каталог');await waitFor(`document.querySelector('[aria-label="Объясняемое слово"]')?.value==='Новая запись'`);
  await input('Эталонная расшифровка','Текст перед редактированием сессии');await click('Редактировать сессию');await opened();
  assert.equal((await js(`window.aliasAI.getRecording(${JSON.stringify(added.id)})`)).referenceText,'Текст перед редактированием сессии','Pending annotations flush before opening session editor');
  await input('Название сессии','Друг • аудитория');await input('Общие условия','Шум переговоров');await js(`document.querySelector('[aria-label="Обновить общие условия существующих записей"]').click()`);await click('Сохранить изменения');await closed();
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false' && document.querySelector('[aria-label="Условия записи"]').value==='Шум переговоров'`);
  const updated=await js(`window.aliasAI.getRecording(${JSON.stringify(added.id)})`);assert.equal(updated.referenceText,'Текст перед редактированием сессии');assert.equal(updated.sessionName,'Друг • аудитория');
  assert.equal((await js(`window.aliasAI.getRecording(${JSON.stringify(fixture.sources[1].id)})`)).conditions,'Индивидуальные условия');
  assert.equal((await js(`window.aliasAI.listRecordings({query:'ДРУГ • АУДИТОРИЯ'})`)).total,3);assert.equal((await js(`window.aliasAI.listRecordings({trash:true,query:'ДРУГ • АУДИТОРИЯ'})`)).total,1);
  await choose('Фильтр сессии',fixture.session.id);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===3`);
  assert.equal(await js(`document.querySelector('[aria-label="Фильтр сессии"]').selectedOptions[0].textContent`),'Друг • аудитория');
  await choose('Фильтр разметки','verified');await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===1`);
  assert.equal(await js(`document.querySelector('.catalog-item-selected').dataset.recordingId`),fixture.sources[0].id);
  await input('Поиск записей','СНЕГИРЬ');await sleep(250);assert.equal(await js(`document.querySelectorAll('[data-recording-id]').length`),1);
  await choose('Фильтр сессии',fixture.other.id);await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===0`);
  assert.equal(await js(`!!document.querySelector('[aria-label="Объясняемое слово"]')`),false);
  assert.equal(await js(`document.querySelector('audio').getAttribute('src')`),null);
  await choose('Фильтр разметки','all');await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'`);
  await input('Поиск записей','');await waitFor(`document.querySelectorAll('[data-recording-id]').length===1`);
  assert.equal(await js(`document.querySelector('.catalog-item-selected').dataset.recordingId`),fixture.sources[3].id);
  await choose('Фильтр сессии','__none__');await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelector('.catalog-item-selected')?.dataset.recordingId===${JSON.stringify(fixture.unassignedId)}`);
  await choose('Фильтр сессии',fixture.session.id);await waitFor(`document.querySelectorAll('[data-recording-id]').length===3`);
  await js(`document.querySelectorAll('[aria-label="Раздел каталога"] button')[1].click()`);await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===1`);
  assert.equal(await js(`document.querySelector('[aria-label="Фильтр сессии"]').value`),fixture.session.id);
  await choose('Фильтр разметки','verified');await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===0`);
  await choose('Фильтр разметки','all');await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===1`);
  await js(`document.querySelector('[aria-label="Раздел каталога"] button').click()`);await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===3`);
  await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const geometry=await js(`(()=>{const dock=document.querySelector('[data-playback-dock]').getBoundingClientRect();return {h:innerHeight,body:document.body.scrollHeight,filtersBottom:document.querySelector('.catalog-filters').getBoundingClientRect().bottom,listBottom:document.querySelector('.catalog-list').getBoundingClientRect().bottom,dockTop:dock.top};})()`);
  assert.equal(geometry.h,geometry.body);assert.ok(geometry.filtersBottom<geometry.dockTop&&geometry.listBottom<=geometry.dockTop,JSON.stringify(geometry));
  writeFileSync(path.join(profile,'catalog-session-filter-minimum.png'),(await win.webContents.capturePage()).toPNG());
  console.info('PASS: Catalog session/status/text filters compose, include unassigned/trash, clear stale selection/audio on empty results and fit minimum window');
  await click('Оценка');await waitFor(`!!document.querySelector('[aria-label="Сессия для оценки"]')`);await choose('Сессия для оценки',fixture.session.id);await waitFor(`document.querySelectorAll('.evaluation-candidate').length===3`);
  assert.equal(await js(`document.querySelector('[aria-label="Сессия для оценки"]').selectedOptions[0].textContent`),'Друг • аудитория');
  writeFileSync(path.join(profile,'state.json'),JSON.stringify({newId:added.id}));
  console.info('PASS: future takes use edited defaults; Catalog entry flushes annotations, optional propagation refreshes the editor, search/trash/evaluation filters retain the same session ID');app.exit(0);
}
setTimeout(()=>{console.error('Session edit smoke timed out');app.exit(1);},55000).unref();
require('../dist-electron/electron/main.cjs');

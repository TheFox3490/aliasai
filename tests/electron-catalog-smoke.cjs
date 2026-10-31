const { app, Menu } = require('electron');
const path = require('node:path');
const { writeFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const profile = process.argv[2];
const stage = process.argv[3];
app.setPath('userData', profile);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', path.join(profile, 'recordings', 'legacy-first.wav'));
let win;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = code => win.webContents.executeJavaScript(code, true);
async function waitFor(code, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await js(code)) return; await sleep(50); }
  throw new Error(`Timeout: ${code}\n${await js('document.body.innerText')}`);
}
async function click(text) { await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)} || b.getAttribute('aria-label')===${JSON.stringify(text)}).click()`); }
async function input(label, value) {
  await js(`{ const e=document.querySelector('[aria-label=${JSON.stringify(label)}]');
    const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});
    e.dispatchEvent(new Event('input',{bubbles:true})); }`);
}
async function select(label, value) {
  await js(`{ const e=document.querySelector('select[aria-label=${JSON.stringify(label)}]'); e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true})); }`);
}
const reference = 'Это птица, у неё красная грудка, а не синица.';
const finalWord = 'Снегирь — правка перед закрытием';
const { RecordingCatalog } = require('../dist-electron/electron/catalog.cjs');
const readAudio = RecordingCatalog.prototype.audio;
let slowAudio = false, failAudio = false;
let slowList = false;
const readList = RecordingCatalog.prototype.list;
RecordingCatalog.prototype.list = function(query) {
  const result = readList.call(this, query);
  return slowList ? sleep(150).then(() => result) : result;
};
RecordingCatalog.prototype.audio = async function(id) {
  if (slowAudio) await sleep(400);
  if (failAudio) throw new Error('Simulated read failure');
  return readAudio.call(this, id);
};

async function stableSwitch(id, word, failure = false) {
  slowAudio = true; failAudio = failure;
  await js(`{
    const player=document.querySelector('audio'), bar=document.querySelector('.audio-player'), seek=document.querySelector('.player-seek');
    const selectors=['.app-toolbar','.workspace','.annotation-fields','.playback-dock','.playback-heading','.audio-player','.player-seek','.recording-path','.app-statusbar'];
    const rects=()=>selectors.map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height]});
    const initial=rects(), oldWord=document.querySelector('[aria-label="Объясняемое слово"]').value;
    const field=document.querySelector('[aria-label="Эталонная расшифровка"]');
    const background=getComputedStyle(field).backgroundColor;
    const trace=window.switchTrace={stopped:false,samples:0,violations:[]};
    const sample=()=>{
      if(trace.stopped)return;
      trace.samples++;
      if(document.querySelector('audio')!==player)trace.violations.push('player replaced');
      if(document.querySelector('.audio-player')!==bar||document.querySelector('.player-seek')!==seek)trace.violations.push('transport replaced');
      if(JSON.stringify(rects())!==JSON.stringify(initial))trace.violations.push('layout shifted');
      if(getComputedStyle(field).backgroundColor!==background)trace.violations.push('editor flashed');
      if(Array.from(document.querySelectorAll('[data-recording-id]')).some(e=>getComputedStyle(e).opacity!=='1'))trace.violations.push('list flashed');
      if(document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='true'){
        if(!document.querySelector('.annotation-panel').inert)trace.violations.push('editor editable while loading');
        if(document.querySelector('[aria-label="Объясняемое слово"]').value!==oldWord)trace.violations.push('metadata published before audio');
      }
      requestAnimationFrame(sample);
    };requestAnimationFrame(sample);
    document.querySelector('[data-recording-id="${id}"]').click();
  }`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='true'`);
  assert.equal(await js(`document.querySelector('audio').paused`), true, 'Previous playback stops during navigation');
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false' && document.querySelector('[aria-label="Объясняемое слово"]').value===${JSON.stringify(word)}`);
  if (failure) {
    await waitFor(`document.querySelector('.playback-empty')?.textContent.includes('Simulated read failure') && !document.querySelector('audio').getAttribute('src')`);
    assert.equal(await js(`getComputedStyle(document.querySelector('.audio-player')).visibility`), 'hidden');
  } else await waitFor(`document.querySelector('audio').readyState>=1 && !document.querySelector('.player-seek').disabled`);
  const trace = await js(`window.switchTrace.stopped=true;({samples:window.switchTrace.samples,violations:[...new Set(window.switchTrace.violations)]})`);
  assert.ok(trace.samples>3, JSON.stringify(trace)); assert.deepEqual(trace.violations,[],JSON.stringify(trace));
  slowAudio = false; failAudio = false;
}

async function stableScope(trash) {
  slowList = true; slowAudio = true;
  await js(`{
    const scope=document.querySelector('[aria-label="Раздел каталога"]'), bar=document.querySelector('.audio-player'), seek=document.querySelector('.player-seek');
    const oldWord=document.querySelector('[aria-label="Объясняемое слово"]').value;
    const rect=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
    const before=JSON.stringify([rect(scope),rect(bar),rect(seek)]);
    const trace=window.scopeTrace={stopped:false,samples:0,violations:[]};
    const sample=()=>{
      if(trace.stopped)return;trace.samples++;
      if(document.querySelector('.audio-player')!==bar||document.querySelector('.player-seek')!==seek)trace.violations.push('transport replaced');
      if(JSON.stringify([rect(scope),rect(bar),rect(seek)])!==before)trace.violations.push('geometry changed');
      if(Array.from(scope.querySelectorAll('button')).some(b=>getComputedStyle(b).opacity!=='1'))trace.violations.push('scope buttons flashed');
      if(document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='true' && document.querySelector('[aria-label="Объясняемое слово"]')?.value!==oldWord)trace.violations.push('intermediate empty or wrong selection');
      requestAnimationFrame(sample);
    };requestAnimationFrame(sample);scope.querySelectorAll('button')[${trash ? 1 : 0}].click();
  }`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='true'`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false' && document.querySelectorAll('[aria-label="Раздел каталога"] button')[${trash ? 1 : 0}].getAttribute('aria-pressed')==='true'`);
  await waitFor(`!document.querySelector('.player-seek').disabled`);
  const trace = await js(`window.scopeTrace.stopped=true;({samples:scopeTrace.samples,violations:[...new Set(scopeTrace.violations)]})`);
  assert.ok(trace.samples>3);assert.deepEqual(trace.violations,[],JSON.stringify(trace));
  slowList = false; slowAudio = false;
}
async function saved(word = 'Снегирь') {
  await waitFor(`window.aliasAI.getRecording('legacy-first').then(r=>r.word===${JSON.stringify(word)} && r.referenceText===${JSON.stringify(reference)} && r.referenceStatus==='verified')`);
  await waitFor(`document.querySelector('button[role="tab"]').disabled===false`);
}

app.on('browser-window-created', (_event, window) => {
  win = window;
  win.webContents.once('did-finish-load', () => run().catch(error => { console.error(error); app.exit(1); }));
});
async function run() {
  win.setTitle('AliasAI — автоматическая проверка каталога');
  await waitFor(`!!document.querySelector('audio') && document.querySelector('audio').readyState>=1`);
  const contentSize=win.getContentSize();
  assert.equal(Menu.getApplicationMenu(),null);
  for(const event of [
    {type:'keyDown',keyCode:'Alt'}, {type:'keyUp',keyCode:'Alt'},
    {type:'keyDown',keyCode:'Alt',modifiers:['alt']}, {type:'keyDown',keyCode:'Shift',modifiers:['alt','shift']},
    {type:'keyUp',keyCode:'Shift',modifiers:['alt']}, {type:'keyUp',keyCode:'Alt'},
  ]) win.webContents.sendInputEvent(event);
  await sleep(80);
  assert.equal(win.isMenuBarVisible(),false);assert.deepEqual(win.getContentSize(),contentSize);
  console.info('PASS: no native application menu; Alt/Alt+Shift leave the menu hidden and content size unchanged');
  assert.equal((await js('window.aliasAI.listRecordings()')).totalAll, 2);
  if (stage === 'restart') {
    await click('Каталог');
    await waitFor(`!!document.querySelector('[aria-label="Объясняемое слово"]')`);
    await saved(finalWord);
    assert.equal(await js(`document.querySelector('[aria-label="Объясняемое слово"]').value`), finalWord);
    assert.equal(await js(`document.querySelector('[aria-label="Условия записи"]').value`), 'Шумная аудитория; далеко от микрофона');
    console.info('PASS: actual Electron restart restores SQLite annotations, status, legacy catalog and audio');
    app.exit(0);
    return;
  }
  await click('Включить микрофон');
  await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Выключить микрофон'&&!b.disabled)`);
  await click('Каталог');
  await waitFor(`!!document.querySelector('[aria-label="Эталонная расшифровка"]')`);
  // A connected microphone must not turn Space in the catalog into a new take.
  await js(`document.activeElement?.blur(); window.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true})); window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',key:' ',bubbles:true}));`);
  await input('Объясняемое слово', 'Снегирь');
  await input('Условия записи', 'Шумная аудитория; далеко от микрофона');
  await input('Эталонная расшифровка', reference);
  await select('Статус разметки', 'verified');
  await js(`window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyS',key:'s',ctrlKey:true,bubbles:true}))`);
  await saved();
  assert.equal((await js('window.aliasAI.listRecordings()')).totalAll, 2);
  console.info('PASS: legacy migration → fields → verified reference → Ctrl+S; catalog Space does not record');

  slowList=true;
  await js(`document.querySelector('[aria-label="Поиск записей"]').focus()`);
  await input('Поиск записей','СНЕГ');
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='true'`);
  assert.equal(await js(`document.activeElement.getAttribute('aria-label')`),'Поиск записей');
  await input('Поиск записей','СНЕГИРЬ');await sleep(600);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-recording-id]').length===1`);
  assert.equal(await js(`document.activeElement.getAttribute('aria-label')`),'Поиск записей');
  assert.equal(await js(`document.querySelector('[aria-label="Поиск записей"]').value`),'СНЕГИРЬ');
  slowList=false;await input('Поиск записей','');await waitFor(`document.querySelectorAll('[data-recording-id]').length===2`);
  console.info('PASS: delayed live search keeps input focus and the latest typed query');

  await input('Поиск записей', 'СНЕГИРЬ');
  await waitFor(`document.querySelectorAll('[data-recording-id]').length===1`);
  await select('Фильтр разметки', 'verified');
  await waitFor(`document.querySelectorAll('[data-recording-id]').length===1`);
  await input('Поиск записей', '');
  await select('Фильтр разметки', 'all');
  await waitFor(`document.querySelectorAll('[data-recording-id]').length===2`);
  await js(`document.querySelector('[data-recording-id="legacy-second"]').click()`);
  await waitFor(`document.querySelector('[aria-label="Объясняемое слово"]').value==='' && document.querySelector('audio').duration>1.4`);
  await js(`document.querySelector('[data-recording-id="legacy-first"]').click()`);
  await waitFor(`document.querySelector('[aria-label="Объясняемое слово"]').value==='Снегирь'`);
  const played = await js(`(async()=>{const a=document.querySelector('audio');await a.play();await new Promise(r=>setTimeout(r,150));a.pause();return a.currentTime>0})()`);
  assert.equal(played, true);
  console.info('PASS: Russian search, status filter, switching samples and persisted WAV playback');

  await stableSwitch('legacy-second', '');
  await stableSwitch('legacy-first', 'Снегирь', true);
  await stableSwitch('legacy-second', '');
  await stableSwitch('legacy-first', 'Снегирь');
  console.info('PASS: delayed selection keeps player node/layout/colors stable; failed audio clears stale source and next selection recovers');

  await js(`document.querySelector('[data-recording-id="legacy-second"]').click()`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false' && document.querySelector('[aria-label="Объясняемое слово"]').value===''`);
  assert.equal(await js(`!!document.querySelector('button[aria-label="Переместить в корзину"] svg')`),true);
  await click('Переместить в корзину');await waitFor(`!!document.querySelector('dialog[open]')`);
  assert.equal(await js(`document.activeElement.textContent.trim()`),'Отмена');
  assert.equal((await js('window.aliasAI.listRecordings()')).totalAll,2,'Opening confirmation must not move the recording');
  win.setContentSize(700,560);await sleep(100);
  writeFileSync(path.join(profile,'trash-dialog-minimum.png'),(await win.webContents.capturePage()).toPNG());
  win.focus();win.webContents.focus();
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
  await waitFor(`!document.querySelector('dialog')`);
  assert.equal((await js('window.aliasAI.listRecordings()')).totalAll,2,'Default Enter cancels');
  await click('Переместить в корзину');await waitFor(`!!document.querySelector('dialog[open]')`);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await waitFor(`!document.querySelector('dialog')`);
  assert.equal((await js('window.aliasAI.listRecordings()')).trashTotal,0,'Escape cancels');
  await click('Переместить в корзину');await waitFor(`!!document.querySelector('dialog[open]')`);await click('Отмена');
  await waitFor(`!document.querySelector('dialog')`);
  await click('Переместить в корзину');await waitFor(`!!document.querySelector('dialog[open]')`);await click('Переместить');
  await waitFor(`!document.querySelector('dialog') && document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'`);
  assert.equal((await js(`window.aliasAI.getRecording('legacy-second')`)).deletedAt!==null,true);
  assert.equal((await js(`window.aliasAI.getRecording('legacy-first')`)).deletedAt,null);
  console.info('PASS: SVG trash button opens confirmation; default Enter, Escape and Cancel preserve records; explicit confirm moves only the intended source');
  await waitFor(`document.querySelectorAll('[data-recording-id]').length===1`);
  await stableScope(true);await stableScope(false);await stableScope(true);await stableScope(false);
  await stableScope(true);await click('Восстановить запись');
  await waitFor(`!!document.querySelector('dialog[open]')`);
  assert.equal(await js(`document.querySelector('dialog h2').textContent`),'Восстановить запись из корзины?');
  assert.equal(await js(`document.activeElement.textContent.trim()`),'Отмена');
  assert.equal((await js('window.aliasAI.listRecordings({trash:true})')).total,1,'Opening restore confirmation keeps the record in trash');
  await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  writeFileSync(path.join(profile,'restore-dialog-minimum.png'),(await win.webContents.capturePage()).toPNG());
  win.focus();win.webContents.focus();
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
  await waitFor(`!document.querySelector('dialog')`);
  assert.equal((await js('window.aliasAI.listRecordings({trash:true})')).total,1,'Default Enter cancels restore');
  await click('Восстановить запись');await waitFor(`!!document.querySelector('dialog[open]')`);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await waitFor(`!document.querySelector('dialog')`);
  assert.equal((await js('window.aliasAI.listRecordings({trash:true})')).total,1,'Escape cancels restore');
  await click('Восстановить запись');await waitFor(`!!document.querySelector('dialog[open]')`);await click('Отмена');
  await waitFor(`!document.querySelector('dialog')`);
  assert.equal((await js('window.aliasAI.listRecordings({trash:true})')).total,1,'Cancel keeps record in trash');
  await click('Восстановить запись');await waitFor(`!!document.querySelector('dialog[open]')`);await click('Восстановить');
  await waitFor(`!document.querySelector('dialog')`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'`);
  assert.equal((await js('window.aliasAI.listRecordings({trash:true})')).total,0,'Explicit confirmation restores the record');
  console.info('PASS: restore confirmation preserves source on open/Enter/Escape/Cancel and restores only after explicit confirmation');
  await js(`document.querySelector('[aria-label="Раздел каталога"] button').click()`);
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'`);
  await waitFor(`document.querySelectorAll('[data-recording-id]').length===2`);
  await click('Воспроизвести');await waitFor(`!document.querySelector('audio').paused && document.querySelector('audio').currentTime>0`);
  await click('Пауза');assert.equal(await js(`document.querySelector('audio').paused`),true);
  await input('Позиция воспроизведения','0.5');
  await waitFor(`Math.abs(document.querySelector('audio').currentTime-0.5)<0.1`);
  await input('Громкость воспроизведения','0.4');await waitFor(`Math.abs(document.querySelector('audio').volume-0.4)<0.01`);
  await click('Выключить звук');await waitFor(`document.querySelector('audio').muted`);await click('Включить звук');
  assert.equal(await js(`document.querySelector('audio').hasAttribute('controls')`),false);
  console.info('PASS: Catalog/Trash switches atomically without fading; persistent custom transport plays/pauses/seeks/adjusts volume/mutes');

  await input('Эталонная расшифровка', '');
  await js(`window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyS',key:'s',ctrlKey:true,bubbles:true}))`);
  await waitFor(`document.querySelector('[role="status"]').textContent.includes('заполните')`);
  await select('Фильтр сессии','__none__');
  await waitFor(`document.querySelector('.catalog-workspace').getAttribute('aria-busy')==='false'&&document.querySelector('[aria-label="Фильтр сессии"]').value===''`);
  assert.equal(await js(`document.querySelector('[aria-label="Эталонная расшифровка"]').value`),'');
  assert.equal(await js(`document.querySelector('.catalog-item-selected').dataset.recordingId`),'legacy-first');
  await click('Запись');
  await waitFor(`document.querySelector('[role="status"]').textContent.includes('заполните')`);
  assert.ok(await js(`!!document.querySelector('[aria-label="Эталонная расшифровка"]')`));
  await click('Отменить');
  await waitFor(`document.querySelector('[aria-label="Эталонная расшифровка"]').value===${JSON.stringify(reference)}`);
  await saved();
  await click('Запись');
  await waitFor(`!!document.querySelector('[data-take-step]')`);
  await click('Выключить микрофон');
  await click('Каталог');
  await waitFor(`!!document.querySelector('[aria-label="Эталонная расшифровка"]')`);
  console.info('PASS: invalid verified reference retains the editor; failed save blocks navigation until corrected');

  await input('Объясняемое слово', 'Снегирь — перед обновлением окна');
  const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload();
  await reloaded;
  await waitFor(`!!document.querySelector('audio')`);
  await click('Каталог');
  await waitFor(`document.querySelector('[aria-label="Объясняемое слово"]')?.value==='Снегирь — перед обновлением окна'`);
  await input('Объясняемое слово', 'Снегирь');
  await js(`window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyS',key:'s',ctrlKey:true,bubbles:true}))`);
  await saved();
  console.info('PASS: pending edits are saved before reload, and reloading keeps the window open');

  win.setContentSize(700, 560);
  await sleep(150);
  const layout = await js(`(()=>{
    const targets=Array.from(document.querySelectorAll('input,select,textarea,button,audio'));
    return {w:innerWidth,h:innerHeight,body:document.body.scrollHeight,root:document.documentElement.clientHeight,
      outside:targets.filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.height&&(r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1)}).map(e=>e.getAttribute('aria-label')||e.textContent),
      listScroll:getComputedStyle(document.querySelector('.catalog-list')).overflowY};})()`);
  assert.deepEqual(layout.outside, [], JSON.stringify(layout));
  assert.equal(layout.body, layout.root);
  assert.equal(layout.listScroll, 'auto');
  writeFileSync(path.join(profile, 'catalog-minimum.png'), (await win.webContents.capturePage()).toPNG());
  console.info(`PASS: catalog controls and dock fit ${layout.w}×${layout.h} without document scrolling`);

  // Close immediately, before the autosave debounce; the next real process checks the write.
  await input('Объясняемое слово', finalWord);
  console.info('Checking pending annotation save during native window close…');
  win.close();
}
setTimeout(() => { console.error('Catalog smoke timed out'); app.exit(1); }, 35000).unref();
require('../dist-electron/electron/main.cjs');

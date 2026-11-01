const { app } = require('electron');
const { writeFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const profile=process.argv[2],stage=process.argv[3];
app.setPath('userData',profile);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture',path.join(profile,'input.wav'));
let win, loads=0;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const js=code=>win.webContents.executeJavaScript(code,true);
async function waitFor(code,timeout=12000) { const end=Date.now()+timeout;while(Date.now()<end){if(await js(code))return;await sleep(40);}throw Error(`Timeout: ${code}\n${await js('document.body.innerText')}`); }
async function click(text) { await js(`Array.from((document.querySelector('dialog[open]')||document).querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}).click()`); }
async function input(value) { await js(`{const e=document.querySelector('[aria-label="Слово до записи"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));}`); }
const count=()=>js('window.aliasAI.listRecordings().then(p=>p.totalAll)');
async function step(value) { await waitFor(`document.querySelector('[data-take-step]')?.getAttribute('data-take-step')===${JSON.stringify(value)}`); }
async function hotkey(ms=180) {
  await js('document.activeElement?.blur()');win.focus();win.webContents.focus();
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'F8'});await sleep(ms);win.webContents.sendInputEvent({type:'keyUp',keyCode:'F8'});
}
async function record(ms=700) { await hotkey(ms);await step('review');await waitFor(`document.querySelector('audio').readyState>=1`); }
async function prepare(word) { await step('prepare');await input(word);await click('Готов к записи');await step('armed'); }
async function connect() { await click('Включить микрофон');await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Выключить микрофон'&&!b.disabled)`); }
async function dialog() { await waitFor(`!!document.querySelector('dialog[open]')`); }
async function noDialog() { await waitFor(`!document.querySelector('dialog')`); }
async function screenshot(name) {
  win.setContentSize(700,560);await sleep(100);
  const result=await js(`(()=>{const dock=document.querySelector('[data-playback-dock]').getBoundingClientRect();return {h:innerHeight,body:document.body.scrollHeight,outside:Array.from(document.querySelectorAll('[data-recording-pane] input,[data-recording-pane] button,[data-recording-pane] select')).filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.height&&(r.left<0||r.top<46||r.right>innerWidth+1||r.bottom>dock.top+1)}).map(e=>e.getAttribute('aria-label')||e.textContent)};})()`);
  assert.equal(result.h,result.body);assert.deepEqual(result.outside,[],JSON.stringify(result));
  await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  writeFileSync(path.join(profile,`${name}.png`),(await win.webContents.capturePage()).toPNG());
}
app.on('browser-window-created',(_event,window)=>{
  win=window;
  win.webContents.on('did-finish-load',()=>loads++);
  win.webContents.once('did-finish-load',()=>run().catch(error=>{console.error(error);app.exit(1);}));
});
async function run() {
  win.setTitle('AliasAI — проверка цикла одного дубля');await step('prepare');
  if(stage==='restart') {
    const page=await js('window.aliasAI.listRecordings()');
    assert.equal(page.totalAll,4);assert.deepEqual(page.items.map(item=>item.word).sort(),['Снегирь','Мост','Лес','Финал'].sort());
    assert.equal(await js(`document.querySelector('[aria-label="Слово до записи"]').value`),'');
    assert.equal(await js(`!!document.querySelector('[data-ptt]')`),false);
    assert.ok(page.items.every(item=>item.referenceStatus==='draft'&&item.referenceText===''));
    console.info('PASS: real restart retains only accepted takes and their exact words; next launch is unarmed with an empty word');app.exit(0);return;
  }
  await js(`{const e=document.querySelector('[aria-label="Клавиша разговора"]');e.value='F8';e.dispatchEvent(new Event('change',{bubbles:true}));}`);
  assert.equal(await count(),0);await hotkey();await step('prepare');assert.equal(await count(),0);
  await connect();await screenshot('prepare-minimum');
  await hotkey();await step('prepare');assert.equal(await count(),0);
  assert.equal(await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Готов к записи').disabled`),true);
  await prepare('Снегирь');await screenshot('armed-minimum');
  await hotkey(300);await step('armed');assert.equal(await count(),0);
  await waitFor(`document.body.innerText.includes('Слишком короткое нажатие')`);
  await record(800);
  assert.equal(await count(),0);await screenshot('review-minimum');
  await hotkey();await step('review');assert.equal(await count(),0);
  await js(`(async()=>{const a=document.querySelector('audio');await a.play();await new Promise(r=>setTimeout(r,100));a.pause();})()`);
  const previousAudio=await js(`document.querySelector('audio').src`);
  await click('Перезаписать');await step('armed');assert.equal(await count(),0);await hotkey(300);await step('review');
  assert.equal(await js(`document.querySelector('audio').src`),previousAudio,'Rejected short retake must retain the previous take');
  assert.ok(await js(`document.body.innerText.includes('Предыдущий дубль остался на проверке')`));
  await click('Перезаписать');await step('armed');await record();
  assert.equal(await count(),0);
  await js(`{const b=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Сохранить запись');b.click();b.click();}`);
  await step('saved');assert.equal(await count(),1);
  const first=(await js('window.aliasAI.listRecordings()')).items[0];assert.equal(first.word,'Снегирь');assert.ok(first.durationSeconds>=.5&&first.durationSeconds<1.2);
  await screenshot('saved-minimum');await hotkey();await step('saved');assert.equal(await count(),1);
  await click('Следующее слово');await step('prepare');assert.equal(await js(`document.querySelector('[aria-label="Слово до записи"]').value`),'');
  await hotkey();await step('prepare');assert.equal(await count(),1);
  console.info('PASS: PTT requires preparation, stop creates review only, retake replaces pending audio, save is once-only, next word clears stale text');

  await prepare('Мост');await record();await click('Каталог');await dialog();assert.equal(await count(),1);
  assert.equal(await js('document.activeElement.textContent.trim()'),'Продолжить проверку');
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await noDialog();await step('review');assert.equal(await count(),1);
  await click('Каталог');await dialog();await click('Сохранить запись');await noDialog();
  await waitFor(`!!document.querySelector('[aria-label="Эталонная расшифровка"]')`);assert.equal(await count(),2);
  await click('Запись');await step('saved');await click('Следующее слово');await step('prepare');
  await js(`document.querySelector('[aria-label="Запись без слова"]').click()`);await click('Готов к записи');await step('armed');await record();
  await click('Отбросить');await dialog();
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
  await noDialog();await step('review');assert.equal(await count(),2);
  await click('Отбросить');await dialog();await js(`document.querySelector('dialog').querySelectorAll('button')[1].click()`);
  await noDialog();await step('prepare');assert.equal(await count(),2);
  assert.equal(await js(`document.querySelector('[aria-label="Запись без слова"]').checked`),false);
  console.info('PASS: navigation prompts preserve pending takes; Save continues navigation; explicit free speech and discard do not reuse prior words');

  await prepare('Река');await record();win.close();await dialog();assert.equal(win.isDestroyed(),false);
  await click('Продолжить проверку');await noDialog();await step('review');assert.equal(await count(),2);
  const previousLoads=loads;win.webContents.reload();await dialog();assert.equal(loads,previousLoads);
  await screenshot('pending-dialog-minimum');await js(`document.querySelector('dialog').querySelectorAll('button')[1].click()`);
  await waitFor(`!!document.querySelector('[aria-label="Слово до записи"]')`);await step('prepare');assert.equal(await count(),2);
  assert.equal(loads,previousLoads+1);assert.equal(await js(`document.querySelector('[aria-label="Слово до записи"]').value`),'');
  await connect();await prepare('Лес');await record();
  win.webContents.reload();await dialog();await click('Сохранить запись');
  await waitFor(`!!document.querySelector('[aria-label="Слово до записи"]')`);await step('prepare');assert.equal(await count(),3);
  console.info('PASS: native close can be cancelled; reload waits for explicit discard/save and does not misinterpret an earlier cancelled close');

  await connect();await prepare('Финал');
  await js('document.activeElement?.blur()');win.focus();win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'F8'});
  await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);await sleep(700);
  win.close();await dialog();await step('review');win.webContents.sendInputEvent({type:'keyUp',keyCode:'F8'});
  await dialog();await waitFor(`!Array.from(document.querySelectorAll('dialog button')).find(b=>b.textContent.trim()==='Сохранить запись').disabled`);
  console.info('Checking Save during real native close after a held recording…');await click('Сохранить запись');
}
setTimeout(()=>{console.error('Take cycle smoke timed out');app.exit(1);},80000).unref();
require('../dist-electron/electron/main.cjs');

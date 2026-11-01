// Real Electron IPC, capture and SQLite; deterministic adapters exercise UI lifecycle.
const {app}=require('electron');
const {writeFileSync,readFileSync}=require('node:fs');
const path=require('node:path'),assert=require('node:assert/strict');
const profile=process.argv[2],stage=process.argv[3];
app.setPath('userData',profile);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture',path.join(profile,'input.wav'));
const moduleUnderTest=require('../dist-electron/electron/dialogue.cjs');
const calls=[];let delay=40,allowed=true;
const result=text=>({text,modelLoadMs:1,inferenceMs:2,coldModel:false,environment:{fixture:true},segments:[]});
const OriginalController=moduleUnderTest.ConversationController;
moduleUnderTest.ConversationController=class extends OriginalController {
  constructor(store,root){super(store,root,{
    asr:()=>({transcribe:async()=>result('Привет, меня зовут Анна.'),dispose(){}}),
    chat:()=>{let timer,reject;return {chat:input=>{calls.push(input);return new Promise((a,b)=>{reject=b;timer=setTimeout(()=>a(result('Привет, Анна! Можем поговорить.')),delay);});},dispose(){clearTimeout(timer);reject?.(Error('Fixture cancelled'));}};}
  },{evaluate:async()=>({allow:allowed,status:allowed?'skipped':'checked',reason:allowed?'Судья отключён — пропущено без проверки.':'Тестовое нарушение'})});}
};
let win;const sleep=ms=>new Promise(r=>setTimeout(r,ms)),js=code=>win.webContents.executeJavaScript(code,true);
async function waitFor(code,timeout=15000){const until=Date.now()+timeout;while(Date.now()<until){if(await js(`Boolean(${code})`))return;await sleep(40);}throw Error(`Timeout: ${code}\n${await js('document.body.innerText')}`);}
async function click(text){await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);}
async function choose(label,value){await js(`{const e=document.querySelector('[aria-label=${JSON.stringify(label)}]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));}`);}
async function press(keepFocus=false){if(!keepFocus)await js('document.activeElement?.blur()');win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);await sleep(700);win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});}
async function snapshot(name){await sleep(100);const layout=await js(`(()=>{const e=document.querySelector('.dialogue-controls').getBoundingClientRect();return{bottom:e.bottom,height:innerHeight,body:document.body.scrollHeight,overflow:document.documentElement.scrollWidth>innerWidth};})()`);assert.ok(layout.bottom<=layout.height);assert.equal(layout.body,layout.height);assert.equal(layout.overflow,false);writeFileSync(path.join(profile,`${name}.png`),(await win.webContents.capturePage()).toPNG());}
app.on('browser-window-created',(_event,window)=>{win=window;win.webContents.once('did-finish-load',()=>run().catch(error=>{console.error(error);app.exit(1);}));});
async function run(){
  await waitFor(`document.querySelector('[role="tab"]')`);await click('Диалог');await waitFor(`document.querySelector('.dialogue-workspace')`);
  if(stage==='restart'){
    const state=JSON.parse(readFileSync(path.join(profile,'state.json'),'utf8'));
    await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId===${JSON.stringify(state.audioId)}`);
    const restored=await js(`window.aliasAI.getDialogue(${JSON.stringify(state.audioId)})`);
    assert.deepEqual(restored.turns.map(x=>x.status),['completed','blocked','cancelled']);
    assert.equal(await js(`document.querySelector('.dialogue-assistant').textContent.includes('Привет, Анна!')`),true);
    assert.equal(await js(`document.querySelector('[aria-label="Микрофон диалога"]').disabled`),false);
    assert.equal(await js(`document.body.innerText.includes('Включить микрофон')`),true);
    await snapshot('restart');console.info('PASS: dialogue history, failures and selected mode survive real restart; microphone stays off');app.quit();return;
  }
  await choose('Вход диалога','asr');await click('Новый диалог');await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  const asrId=await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  await click('Включить микрофон');await waitFor(`!document.querySelector('[data-ptt]').disabled`);
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Выключить микрофон').focus()`);
  await press(true);await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===1 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(await js(`document.querySelector('[aria-label="Микрофон диалога"]').disabled`),true,'Space must not activate the focused microphone button');
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Новый диалог').focus()`);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});await sleep(25);win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});
  await waitFor(`document.body.innerText.includes('Слишком короткое нажатие') && !document.querySelector('[data-ptt]').disabled`);
  assert.equal((await js(`window.aliasAI.getDialogue(${JSON.stringify(asrId)})`)).count,1,'a tap must not create a turn');
  assert.equal(await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`),asrId,'Space must not create a new dialogue through focused button');
  await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===2 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(calls[1].messages.length,4);assert.equal(calls[1].messages.at(-1).content,'Привет, меня зовут Анна.');
  assert.equal((await js('window.aliasAI.listRecordings()')).total,0);
  await snapshot('asr-desktop');
  await choose('Вход диалога','audio');await click('Новый диалог');await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId!==${JSON.stringify(asrId)}`);
  const audioId=await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===1 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(calls.at(-1).messages.length,2);assert.equal(calls.at(-1).messages.at(-1).content[0].type,'input_audio');assert.ok(!JSON.stringify(calls.at(-1).messages).includes('Анна'));
  assert.ok(await js(`document.body.innerText.includes('ASR для судьи')`));
  allowed=false;await press();await waitFor(`document.querySelector('[data-turn-status="blocked"]') && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(await js(`document.querySelectorAll('.dialogue-assistant').length`),1);
  allowed=true;delay=5000;await press();await waitFor(`document.querySelector('[data-turn-status="pending"]') && !Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Остановить ответ').disabled`);
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Остановить ответ').focus()`);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});await sleep(40);win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});await sleep(80);
  assert.equal((await js('window.aliasAI.getDialogueStatus()')).busy,true,'Space while busy must not click the focused Stop button');
  await sleep(100);await click('Остановить ответ');await waitFor(`document.querySelector('[data-turn-status="cancelled"]') && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(await js(`document.querySelectorAll('.dialogue-assistant').length`),1);
  const count=await js(`window.aliasAI.getDialogue(${JSON.stringify(audioId)}).then(x=>x.count)`);
  await js('document.activeElement?.blur()');win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});await sleep(200);await js(`window.dispatchEvent(new Event('blur'))`);win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});await sleep(200);
  assert.equal(await js(`window.aliasAI.getDialogue(${JSON.stringify(audioId)}).then(x=>x.count)`),count,'blur must not auto-send a partial recording');
  win.setContentSize(700,560);await snapshot('audio-compact');
  await click('Запись');await waitFor(`document.querySelector('[data-take-step]')`);await click('Диалог');await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId===${JSON.stringify(audioId)}`);
  writeFileSync(path.join(profile,'state.json'),JSON.stringify({asrId,audioId}));
  console.info('PASS: actual PTT sends without a card/acceptance; ASR/audio paths, judge block, cancel, blur, navigation and compact layout');app.quit();
}
require('../dist-electron/electron/main.cjs');

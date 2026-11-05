// Real Electron IPC, capture and SQLite; deterministic adapters exercise UI lifecycle.
const {app,ipcMain}=require('electron');
const {writeFileSync,readFileSync}=require('node:fs');
const path=require('node:path'),assert=require('node:assert/strict');
const profile=process.argv[2],stage=process.argv[3];
app.setPath('userData',profile);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture',path.join(profile,'input.wav'));
const moduleUnderTest=require('../dist-electron/electron/dialogue.cjs');
const calls=[];let delay=40,allowed=true,failureKind=null;
const {deepseekModelId}=require('../dist-electron/shared/dialogue.js');
const {deepseekProfile}=require('../dist-electron/shared/model-profiles.js');
const {remoteChatRequest,RemoteChatError}=require('../dist-electron/electron/remote-chat.cjs');
let audioDelay=0,audioFailures=0,dialogueStore;
const result=text=>({text,modelLoadMs:1,inferenceMs:2,coldModel:false,environment:{fixture:true,usage:{prompt_tokens:100,completion_tokens:20}},segments:[]});
const OriginalController=moduleUnderTest.ConversationController;
moduleUnderTest.ConversationController=class extends OriginalController {
  constructor(store,root){super(store,root,{
    asr:()=>({transcribe:async()=>result('Привет, меня зовут Анна.'),dispose(){}}),
    chat:config=>{let timer,reject;return {chat:input=>{calls.push(remoteChatRequest(input.messages,config.profile));return new Promise((a,b)=>{reject=b;timer=setTimeout(()=>failureKind?b(new RemoteChatError(failureKind,'Native diagnostic')):a({...result('Привет, Анна! Можем поговорить.'),...(config.profile.id===deepseekProfile.id?{reasoning_content:'\nRemote thinking '+calls.length+'  '}:{})}),delay);});},dispose(){clearTimeout(timer);reject?.(Error('Fixture cancelled'));}};}
  },{evaluate:async()=>({allow:allowed,status:allowed?'skipped':'checked',reason:allowed?'Судья отключён — пропущено без проверки.':'Тестовое нарушение'})});
    dialogueStore=store;
    if(stage==='restart') { const latest=store.list()[0]; if(latest){const turn=store.get(latest.id).turns.find(t=>t.status==='completed');turn.environment.promptVersion='ru-dialogue-v1';store.update(turn);} }
  }
};
let win;const sleep=ms=>new Promise(r=>setTimeout(r,ms)),js=code=>win.webContents.executeJavaScript(code,true);
async function waitFor(code,timeout=15000){const until=Date.now()+timeout;while(Date.now()<until){if(await js(`Boolean(${code})`))return;await sleep(40);}throw Error(`Timeout: ${code}\n${await js('JSON.stringify(window.__pttKeys)')}\n${await js('document.body.innerText')}`);}
async function click(text){await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);}
async function choose(label,value){await js(`{const e=document.querySelector('[aria-label=${JSON.stringify(label)}]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));}`);}
async function ptt(type){const key=await js(`document.querySelector('[aria-label="Клавиша разговора"]').value`);win.webContents.sendInputEvent(key==='F8'?{type,keyCode:'F8'}:{type,keyCode:'Control',modifiers:type==='keyDown'?['right','control']:['right']});}
async function press(keepFocus=false){if(!keepFocus)await js('document.activeElement?.blur()');await ptt('keyDown');await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);await sleep(700);await ptt('keyUp');}
async function snapshot(name){await sleep(100);const layout=await js(`(()=>{const e=document.querySelector('.dialogue-controls').getBoundingClientRect();return{bottom:e.bottom,height:innerHeight,body:document.body.scrollHeight,overflow:document.documentElement.scrollWidth>innerWidth};})()`);assert.ok(layout.bottom<=layout.height);assert.equal(layout.body,layout.height);assert.equal(layout.overflow,false);writeFileSync(path.join(profile,`${name}.png`),(await win.webContents.capturePage()).toPNG());}
app.on('browser-window-created',(_event,window)=>{win=window;win.webContents.once('did-finish-load',()=>run().catch(error=>{console.error(error);app.exit(1);}));});
async function run(){
  await waitFor(`document.querySelector('[role="tab"]')`);await click('Диалог');await waitFor(`document.querySelector('.dialogue-workspace')`);
  ipcMain.removeHandler('dialogue:audio');
  ipcMain.handle('dialogue:audio',async(_event,id,turnId)=>{if(audioDelay)await sleep(audioDelay);if(audioFailures){audioFailures--;throw Error('Fixture audio unavailable');}return(await dialogueStore.audio(id,turnId)).bytes;});
  await js(`window.__pttKeys=[];window.addEventListener('keydown',e=>window.__pttKeys.push({code:e.code,key:e.key,location:e.location,ctrl:e.ctrlKey,alt:e.altKey,shift:e.shiftKey}),true)`);
  if(stage==='remote'||stage==='remote-restart'){
    const state=JSON.parse(readFileSync(path.join(profile,'state.json'),'utf8'));
    await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
    if(stage==='remote'){
      await choose('Модель собеседника',deepseekModelId);assert.equal(await js(`document.querySelector('[aria-label="Вход диалога"]').value`),'asr');
      assert.equal(await js(`document.querySelector('[aria-label="Вход диалога"] option[value="audio"]').disabled`),true);
      assert.equal(await js(`document.querySelector('[aria-label="Устройство Gemma"]')===null`),true);
      const old=await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);await click('Новый диалог');await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId!==${JSON.stringify(old)}`);
      state.remoteId=await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);writeFileSync(path.join(profile,'state.json'),JSON.stringify(state));
    }else{
      await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId===${JSON.stringify(state.remoteId)}`);
      assert.equal(await js(`document.querySelector('[aria-label="Модель собеседника"]').value`),deepseekModelId);
      const restored=await js(`window.aliasAI.getDialogue(${JSON.stringify(state.remoteId)})`);assert.equal(restored.turns.length,2);assert.equal(restored.turns[1].reasoning_content,'\nRemote thinking 2  ');
    }
    await click('Включить микрофон');await waitFor(`!document.querySelector('[data-ptt]').disabled && document.querySelector('[aria-label="Уровень микрофона диалога"]').value>.02`);
    const target=stage==='remote'?2:3;
    for(let i=stage==='remote'?0:2;i<target;i++){await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===${i+1} && !document.querySelector('[data-ptt]').disabled`);}
    const last=calls.at(-1);assert.ok(last.messages.every(m=>typeof m.content==='string'));
    const assistants=last.messages.filter(m=>m.role==='assistant');assert.equal(assistants.length,target-1);assert.ok(assistants.every(m=>!Object.hasOwn(m,'reasoning_content')));
    assert.equal(await js(`document.querySelectorAll('[data-reasoning-text]').length`),target);
    assert.equal(await js(`document.querySelector('[data-reasoning-text]').open`),false,'Thinking is collapsed, including after restart');
    assert.equal(await js(`document.querySelector('[data-reasoning-text] p').checkVisibility()`),false);
    assert.equal(await js(`document.body.innerText.includes('Remote thinking')`),false,'Collapsed thoughts do not enter visible chat text');
    await js(`document.querySelector('[data-reasoning-text] summary').click()`);
    assert.equal(await js(`document.querySelector('[data-reasoning-text] p').textContent`),'\nRemote thinking 1  ');
    assert.equal(await js(`document.querySelector('[data-reasoning-text] p').checkVisibility()`),true);
    assert.equal(await js(`document.querySelector('[data-reply-text]').open`),false,'Reasoning and final answer expand independently');
    await sleep(750);assert.equal(await js(`document.querySelector('[data-reasoning-text]').open`),true,'Status polling preserves disclosure state');
    win.setContentSize(700,560);await js(`document.querySelector('[data-reasoning-text]').scrollIntoView({block:'center'})`);await snapshot(stage+'-reasoning-open');win.setContentSize(1000,720);
    await js(`document.querySelector('[data-reasoning-text] summary').click()`);
    assert.equal(await js(`document.querySelector('.dialogue-assistant b').textContent`),deepseekProfile.name);
    await snapshot(stage);win.setContentSize(700,560);await snapshot(stage+'-compact');
    if(stage==='remote-restart'){
      await choose('Модель собеседника','gemma4-e4b');await click('Применить к текущему диалогу');
      await waitFor(`document.querySelector('.dialogue-settings h2').textContent.includes('Gemma')`);
      assert.equal(await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`),state.remoteId);
      assert.equal(await js(`document.querySelectorAll('[data-reasoning-text]').length`),target);
      await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===${target+1}`);
      assert.ok(calls.at(-1).messages.every(m=>!Object.hasOwn(m,'reasoning_content')));
    }
    console.info('PASS: remote ASR-only UI, thoughts saved but omitted from HTTP, independent collapsed reasoning disclosure, model labels and restart');app.quit();return;
  }
  if(stage==='restart'){
    const state=JSON.parse(readFileSync(path.join(profile,'state.json'),'utf8'));
    await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId===${JSON.stringify(state.audioId)}`);
    const restored=await js(`window.aliasAI.getDialogue(${JSON.stringify(state.audioId)})`);
    assert.deepEqual(restored.turns.map(x=>x.status),['completed','completed','blocked','cancelled',...Array(5).fill('completed'),'failed','failed','completed']);
    assert.deepEqual(restored.turns.filter(x=>x.failure).map(x=>x.failure.kind),['generation','context']);
    assert.equal(await js(`document.querySelectorAll('[data-dialogue-error]').length`),2);
    assert.equal(await js(`document.querySelector('.dialogue-assistant').textContent.includes('Привет, Анна!')`),true);
    assert.equal(await js(`document.querySelector('[aria-label="Микрофон диалога"]').disabled`),false);
    assert.equal(await js(`document.body.innerText.includes('Включить микрофон')`),true);
    assert.equal(await js(`document.querySelector('[aria-label="Клавиша разговора"]').value`),'F8');
    assert.equal(await js(`document.body.innerText.includes('Начните новый диалог, чтобы старые ответы не влияли на игру')`),true);
    assert.equal(await js(`document.querySelector('[data-reply-text]').open`),false);
    assert.equal(await js(`document.querySelector('.dialogue-user audio').hasAttribute('src')`),false,'Audio is lazy after restart');
    await snapshot('restart');
    await js(`document.querySelector('[data-dialogue-error="context"]').scrollIntoView({block:'center'})`);await snapshot('restart-context-error');
    console.info('PASS: dialogue history, failures and selected mode survive real restart; microphone stays off');app.quit();return;
  }
  await choose('Вход диалога','asr');await click('Новый диалог');await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  const asrId=await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  assert.equal(await js(`document.querySelector('[aria-label="Клавиша разговора"]').value`),'ControlRight');
  await click('Включить микрофон');await waitFor(`!document.querySelector('[data-ptt]').disabled`);
  await waitFor(`document.querySelector('[aria-label="Уровень микрофона диалога"]').value>.02`);
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Выключить микрофон').focus()`);
  await press(true);await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===1 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(await js(`document.querySelector('[aria-label="Микрофон диалога"]').disabled`),true,'Right Ctrl must not activate the focused microphone button');
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Новый диалог').focus()`);
  await ptt('keyDown');await sleep(25);await ptt('keyUp');
  await waitFor(`document.body.innerText.includes('Слишком короткое нажатие') && !document.querySelector('[data-ptt]').disabled`);
  assert.equal((await js(`window.aliasAI.getDialogue(${JSON.stringify(asrId)})`)).count,1,'a tap must not create a turn');
  assert.equal(await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`),asrId,'PTT must not create a new dialogue through focused button');
  await js('document.activeElement?.blur()');
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Control',modifiers:['left','control']});await sleep(80);win.webContents.sendInputEvent({type:'keyUp',keyCode:'Control',modifiers:['left']});
  assert.ok(!(await js(`document.querySelector('[data-ptt]').textContent`)).includes('Идёт запись'),'Left Ctrl must not record');
  await ptt('keyDown');await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'C',modifiers:['control']});win.webContents.sendInputEvent({type:'keyUp',keyCode:'C',modifiers:['control']});await ptt('keyUp');
  await waitFor(`document.body.innerText.includes('Сочетание клавиш — запись отменена') && !document.querySelector('[data-ptt]').disabled`);
  assert.equal((await js(`window.aliasAI.getDialogue(${JSON.stringify(asrId)})`)).count,1);
  await choose('Клавиша разговора','F8');
  await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===2 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(calls[1].messages.length,4);assert.equal(calls[1].messages.at(-1).content,'Привет, меня зовут Анна.');
  assert.equal((await js('window.aliasAI.listRecordings()')).total,0);
  // Voice controls use the real captured WAV, media clock and decoder.
  assert.equal(await js(`document.querySelector('[data-reply-text]').open`),false);
  assert.equal(await js(`document.querySelector('[data-reasoning-text]')`),null,'No reasoning disclosure for models/turns without saved thoughts');
  assert.equal(await js(`document.querySelector('[data-reply-text] p').checkVisibility()`),false);
  assert.equal(await js(`document.querySelector('.dialogue-assistant .voice-play').disabled`),true,'No fabricated TTS audio');
  await js(`document.querySelector('[data-reply-text] summary').click()`);
  assert.ok(await js(`document.querySelector('[data-reply-text] p').checkVisibility()`));
  await js(`document.querySelector('[data-reply-text] summary').click()`);
  await js(`document.querySelector('.dialogue-user .voice-play').click()`);
  await waitFor(`!document.querySelector('.dialogue-user audio').paused && document.querySelector('.dialogue-user audio').currentTime>0`);
  await js(`document.querySelector('.dialogue-user .voice-play').click()`);
  await waitFor(`document.querySelector('.dialogue-user audio').paused`);
  await js(`window.__voiceNode=document.querySelector('.dialogue-user audio');window.__voiceSrc=window.__voiceNode.src;{const e=document.querySelector('.dialogue-user .voice-seek');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,String(window.__voiceNode.duration/2));e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await waitFor(`Math.abs(document.querySelector('.dialogue-user audio').currentTime-document.querySelector('.dialogue-user audio').duration/2)<.06`);
  await sleep(750);assert.equal(await js(`document.querySelector('.dialogue-user audio')===window.__voiceNode && window.__voiceNode.src===window.__voiceSrc`),true,'Polling must not replace/reload the player');
  assert.equal(await js(`Math.abs(window.__voiceNode.currentTime-window.__voiceNode.duration/2)<.06`),true,'Polling must preserve the seek position');
  await js(`document.querySelector('.dialogue-user .voice-restart').click()`);
  await waitFor(`!document.querySelector('.dialogue-user audio').paused && document.querySelector('.dialogue-user audio').currentTime<.3`);
  await js(`document.querySelectorAll('.dialogue-user .voice-play')[1].click()`);
  await waitFor(`!document.querySelectorAll('.dialogue-user audio')[1].paused`);
  assert.equal(await js(`document.querySelector('.dialogue-user audio').paused`),true,'Only one voice plays');
  await ptt('keyDown');await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);
  assert.equal(await js(`Array.from(document.querySelectorAll('.voice-message audio')).every(a=>a.paused)`),true,'PTT stops playback before capturing');
  await ptt('keyUp');await waitFor(`!document.querySelector('[data-ptt]').disabled && document.body.innerText.includes('Слишком короткое')`);
  assert.equal((await js(`window.aliasAI.getDialogue(${JSON.stringify(asrId)})`)).count,2);
  console.info('PASS: voice play/pause/seek/replay, exclusive playback, PTT stop, stable polling and collapsed model text');
  await snapshot('asr-desktop');
  await js(`document.querySelector('.dialogue-user .voice-play').click()`);await waitFor(`!document.querySelector('.dialogue-user audio').paused`);
  await choose('Вход диалога','audio');await click('Новый диалог');await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId!==${JSON.stringify(asrId)}`);
  assert.equal(await js(`window.__voiceNode.paused`),true,'Changing dialogue stops and unmounts old playback');
  const audioId=await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===1 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(calls.at(-1).messages.length,2);assert.equal(calls.at(-1).messages.at(-1).content[0].type,'input_audio');assert.ok(!JSON.stringify(calls.at(-1).messages).includes('Анна'));
  assert.ok(await js(`document.body.innerText.includes('ASR для судьи')`));
  // An error is retryable; a late load after PTT cannot start playing by itself.
  audioFailures=1;await js(`document.querySelector('.dialogue-user .voice-play').click()`);
  await waitFor(`document.body.innerText.includes('Не удалось открыть аудио')`);
  audioDelay=450;await js(`document.querySelector('.dialogue-user .voice-play').click()`);
  await ptt('keyDown');await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);await ptt('keyUp');
  await sleep(550);assert.equal(await js(`Array.from(document.querySelectorAll('.voice-message audio')).every(a=>a.paused)`),true);
  await waitFor(`!document.querySelector('[data-ptt]').disabled`);audioDelay=0;
  await js(`document.querySelector('.dialogue-user .voice-play').click()`);await waitFor(`!document.querySelector('.dialogue-user audio').paused`);await js(`document.querySelector('.dialogue-user .voice-play').click()`);
  assert.equal(await js(`document.querySelectorAll('.voice-error').length`),0,'Retry clears audio error');
  await js(`document.querySelector('.dialogue-turn summary').focus()`);
  const expanded=await js(`document.querySelector('.dialogue-turn details').open`);
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});await sleep(80);
  assert.equal(await js(`document.querySelector('.dialogue-turn details').open`),!expanded,'Space retains native disclosure behavior');
  assert.equal((await js(`window.aliasAI.getDialogue(${JSON.stringify(audioId)})`)).count,1,'Space must not send a voice turn');
  await press(true);await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===2 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(await js(`document.querySelector('.dialogue-turn details').open`),!expanded,'F8 must not toggle focused ASR disclosure');
  allowed=false;await press();await waitFor(`document.querySelector('[data-turn-status="blocked"]') && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(await js(`document.querySelectorAll('.dialogue-assistant').length`),2);
  allowed=true;delay=5000;await press();await waitFor(`document.querySelector('[data-turn-status="pending"]') && !Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Остановить ответ').disabled`);
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Остановить ответ').focus()`);
  await ptt('keyDown');await sleep(40);await ptt('keyUp');await sleep(80);
  assert.equal((await js('window.aliasAI.getDialogueStatus()')).busy,true,'PTT while busy must not click the focused Stop button');
  await sleep(100);await click('Остановить ответ');await waitFor(`document.querySelector('[data-turn-status="cancelled"]') && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(await js(`document.querySelectorAll('.dialogue-assistant').length`),2);
  const count=await js(`window.aliasAI.getDialogue(${JSON.stringify(audioId)}).then(x=>x.count)`);
  await js('document.activeElement?.blur()');await ptt('keyDown');await sleep(200);await js(`window.dispatchEvent(new Event('blur'))`);await ptt('keyUp');await sleep(200);
  assert.equal(await js(`window.aliasAI.getDialogue(${JSON.stringify(audioId)}).then(x=>x.count)`),count,'blur must not auto-send a partial recording');
  delay=40;allowed=true;
  for(let i=0;i<5;i++) {await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===${i+3} && !document.querySelector('[data-ptt]').disabled`);}
  assert.equal(calls.at(-1).messages.length,14,'Seventh completed turn still includes all six prior pairs');
  for(const kind of ['generation','context']) {
    failureKind=kind;await press();await waitFor(`document.querySelector('[data-dialogue-error="${kind}"]') && !document.querySelector('[data-ptt]').disabled`);
    assert.equal(await js(`document.querySelector('[data-dialogue-error="${kind}"]').getAttribute('role')`),'alert');
    assert.ok(await js(`window.aliasAI.getDialogue(${JSON.stringify(audioId)}).then(async d=>(await window.aliasAI.readDialogueAudio(d.id,d.turns.at(-1).id)).length>0)`));
  }
  failureKind=null;await press();await waitFor(`document.querySelectorAll('[data-turn-status="completed"]').length===8 && !document.querySelector('[data-ptt]').disabled`);
  assert.equal(calls.at(-1).messages.length,16,'Eighth completed turn retains first pair and excludes errors');
  assert.equal(await js(`document.querySelector('.dialogue-controls').textContent.includes('без обрезки')`),true);
  assert.equal(await js(`document.body.textContent.includes('Контекст запроса:')`),true);
  win.setContentSize(700,560);await snapshot('audio-compact');
  await click('Запись');await waitFor(`document.querySelector('[data-take-step]')`);assert.equal(await js(`document.querySelector('[aria-label="Клавиша разговора"]').value`),'F8');await click('Диалог');await waitFor(`document.querySelector('[data-dialogue-id]').dataset.dialogueId===${JSON.stringify(audioId)}`);
  writeFileSync(path.join(profile,'state.json'),JSON.stringify({asrId,audioId}));
  console.info('PASS: actual PTT sends without a card/acceptance; ASR/audio paths, judge block, cancel, blur, navigation and compact layout');app.quit();
}
require('../dist-electron/electron/main.cjs');

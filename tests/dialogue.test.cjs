const test = require('node:test'), assert = require('node:assert/strict');
const { mkdir, readdir, writeFile } = require('node:fs/promises');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DialogueStore } = require('../dist-electron/electron/dialogue-store.cjs');
const { ConversationController, NullJudge } = require('../dist-electron/electron/dialogue.cjs');
const { encodeWav } = require('../dist-electron/shared/wav.js');
const { defaultDialogueConfig } = require('../dist-electron/shared/dialogue.js');
const { deepseekProfile, gemmaProfile } = require('../dist-electron/shared/model-profiles.js');
const { remoteChatRequest, RemoteChatError } = require('../dist-electron/electron/remote-chat.cjs');
const root = path.resolve(__dirname, '..');
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b}); return {promise,resolve,reject}; };
const result = text => ({text,modelLoadMs:2,inferenceMs:3,coldModel:false,environment:{fixture:true},segments:[]});
const request = id => ({dialogueId:id,wav:new Uint8Array(encodeWav([new Float32Array(8000).fill(.1)],16000)),metadata:{schemaVersion:1,startedAt:new Date().toISOString(),stopReason:'released',limitSeconds:20,microphoneLabel:'Fixture',requested:{deviceId:'default',noiseSuppression:false,autoGainControl:false,echoCancellation:false},trackSettings:{sampleRate:16000},audioContextSampleRate:16000}});
async function fixture(mode = 'asr', options = {}) {
  const dir = path.join(root,'artifacts',`dialogue-unit-${randomUUID()}`); await mkdir(dir,{recursive:true});
  const store = await DialogueStore.open(dir), dialogue = store.create({...defaultDialogueConfig,mode,...(options.profile?{profile:options.profile,profileId:options.profile.id}:{})});
  const calls=[], disposal={asr:0,chat:0}, tts=[];
  const factories = {asr:() => ({transcribe:options.recognize ?? (async()=>result('Привет, меня зовут Анна.')),dispose(){disposal.asr++;}}),chat:() => ({chat:async input=>{calls.push(structuredClone(input));return options.generate ? options.generate(input) : result('Привет, Анна!');},dispose(){disposal.chat++;options.disposed?.();}})};
  const controller=new ConversationController(store,root,factories,options.judge ?? new NullJudge(),{async speak(text,signal){signal.throwIfAborted();tts.push(text);return 'disabled'},stop(){}},options.timeoutMs ?? 3000);
  return {dir,store,dialogue,controller,calls,disposal,tts,async close(){await controller.dispose();store.close();}};
}

test('dialogue migration backs up the database and removes only existing empty conversations once', async () => {
  const f = await fixture();
  const empty = f.store.create(defaultDialogueConfig);
  const recorded = await f.store.add(request(f.dialogue.id));
  const originalAudio = await f.store.audio(f.dialogue.id, recorded.id);
  const unconfigured = f.store.create(defaultDialogueConfig);
  await f.store.add(request(unconfigured.id));
  const legacy = f.store.db.prepare('UPDATE dialogues SET config=? WHERE id=?');
  legacy.run(JSON.stringify({mode:'asr',asr:'gigaam-v3-ctc',model:deepseekProfile.id,backend:'vulkan',threads:8}),f.dialogue.id);
  legacy.run(JSON.stringify({mode:'audio',asr:'gigaam-v3-ctc',profile:{id:'old',name:'Старая модель',kind:'managed',gguf:'old.gguf'}}),unconfigured.id);
  f.store.db.exec('PRAGMA user_version=0');
  await f.close();

  const migrated = await DialogueStore.open(f.dir);
  assert.throws(() => migrated.get(empty.id), /не найден/);
  assert.equal(migrated.get(f.dialogue.id).turns[0].status, 'interrupted');
  assert.deepEqual(migrated.get(f.dialogue.id).config,{mode:'asr',asr:'gigaam-v3-ctc',profileId:deepseekProfile.id,profile:deepseekProfile});
  assert.equal(migrated.get(unconfigured.id).config.unresolvedProfile,'Старая модель');
  assert.equal(migrated.updateConnection(unconfigured.id, defaultDialogueConfig).count,1);
  assert.equal((await migrated.audio(f.dialogue.id, recorded.id)).sha256, originalAudio.sha256);
  const newEmpty = migrated.create(defaultDialogueConfig);
  migrated.close();

  const files = (await readdir(f.dir)).filter(file => file.endsWith('.bak'));
  assert.equal(files.length, 1);
  const backup = new DatabaseSync(path.join(f.dir, files[0]), { readOnly: true });
  assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM dialogues').get().count, 3);
  backup.close();
  const reopened = await DialogueStore.open(f.dir);
  assert.equal(reopened.get(newEmpty.id).count, 0);
  reopened.close();
});

test('generation migration updates dialogue snapshots without pruning newer empty dialogues', async () => {
  const f = await fixture();
  const empty = f.store.create(defaultDialogueConfig);
  const turn = await f.store.add(request(f.dialogue.id));
  const oldConfig = { ...f.dialogue.config, profile: { ...gemmaProfile, reasoningEffort: 'none' } };
  f.store.db.prepare('UPDATE dialogues SET config=? WHERE id=?').run(JSON.stringify(oldConfig), f.dialogue.id);
  f.store.update({ ...turn, status: 'completed', reply: 'Компас?', environment: { ...turn.environment, config: oldConfig } });
  f.store.db.exec('PRAGMA user_version=2');
  await f.close();

  const migrated = await DialogueStore.open(f.dir);
  try {
    const dialogue = migrated.get(f.dialogue.id);
    assert.equal(dialogue.config.profile.thinkingEnabled, false);
    assert.equal(dialogue.config.profile.reasoningEffort, undefined);
    assert.deepEqual(dialogue.turns[0].environment.config, dialogue.config);
    assert.equal(dialogue.turns[0].reply, 'Компас?');
    assert.equal(migrated.get(empty.id).count, 0);
  } finally { migrated.close(); }
});

test('ASR gate precedes generation; natural replies and successful history persist outside reference catalog', async()=>{
  const gate=deferred(),entered=deferred(),f=await fixture('asr',{judge:{evaluate:async()=>{entered.resolve();return gate.promise;}}});
  try {
    const pending=f.controller.send(request(f.dialogue.id));await entered.promise;
    assert.equal(f.calls.length,0); assert.equal(f.store.get(f.dialogue.id).turns[0].reply,'');
    gate.resolve({allow:true,status:'skipped',reason:'Без проверки'});await pending;
    await f.controller.send(request(f.dialogue.id));
    const second=f.calls[1].messages;assert.deepEqual(second.map(x=>x.role),['system','user','assistant','user']);
    assert.equal(second[1].content,'Привет, меня зовут Анна.');assert.equal(second[2].content,'Привет, Анна!');
    assert.equal(f.store.get(f.dialogue.id).turns[0].tts,'disabled');assert.equal(f.tts.length,2);
    await f.controller.dispose();f.store.close();
    const reopened=await DialogueStore.open(f.dir);assert.equal(reopened.get(f.dialogue.id).count,2);reopened.close();
  } finally { await f.controller.dispose(); /* store already closed on success */ }
});

test('Omni generates concurrently but withholds response/TTS until judge allows; ASR text never enters its messages', async()=>{
  const gate=deferred(),generated=deferred();const f=await fixture('audio',{judge:{evaluate:()=>gate.promise},generate:async()=>{generated.resolve();return result('Свободный ответ');}});
  try {
    const pending=f.controller.send(request(f.dialogue.id));await generated.promise;
    await new Promise(r=>setImmediate(r));
    const turn=f.store.get(f.dialogue.id).turns[0];assert.equal(turn.reply,'');assert.equal(f.tts.length,0);
    assert.equal(f.calls[0].messages.at(-1).content[0].type,'input_audio');
    assert.ok(!JSON.stringify(f.calls[0].messages).includes('Анна'));
    gate.resolve({allow:true,status:'checked',reason:'Разрешено'});await pending;
    assert.equal(f.store.get(f.dialogue.id).turns[0].reply,'Свободный ответ');assert.equal(f.tts.length,1);
    await f.controller.send(request(f.dialogue.id));
    const history=f.calls[1].messages;assert.equal(history[1].content[0].type,'input_audio');assert.equal(history[2].content,'Свободный ответ');
  } finally {await f.close();}
});

test('blocked Omni turn kills in-flight generation, publishes no reply and never contaminates later history', async()=>{
  const generated=deferred(),enginePending=deferred();let allow=false;
  const f=await fixture('audio',{judge:{evaluate:async()=>{await generated.promise;return {allow,status:'checked',reason:'Нарушение'};}},generate:()=>{generated.resolve();return allow?result('Следующий ответ'):enginePending.promise},disposed:()=>enginePending.reject(Error('stopped'))});
  try {
    await f.controller.send(request(f.dialogue.id));const turn=f.store.get(f.dialogue.id).turns[0];
    assert.equal(turn.status,'blocked');assert.equal(turn.reply,'');assert.equal(f.tts.length,0);assert.ok(f.disposal.chat);
    allow=true;await f.controller.send(request(f.dialogue.id));assert.equal(f.calls[1].messages.length,2);
  } finally {await f.close();}
});

test('ASR denial never calls model; judge failure cancels parallel model and cannot bypass the gate', async()=>{
  const deny=await fixture('asr',{judge:{evaluate:async()=>({allow:false,status:'checked',reason:'Нельзя'})}});
  try {await deny.controller.send(request(deny.dialogue.id));assert.equal(deny.calls.length,0);assert.equal(deny.store.get(deny.dialogue.id).turns[0].status,'blocked');} finally {await deny.close();}
  const fail=await fixture('audio',{judge:{evaluate:async()=>{throw Error('judge unavailable');}}});
  try {await fail.controller.send(request(fail.dialogue.id));const turn=fail.store.get(fail.dialogue.id).turns[0];assert.equal(turn.status,'failed');assert.match(turn.error,/judge unavailable/);assert.equal(turn.reply,'');assert.equal(fail.tts.length,0);} finally {await fail.close();}
});

test('cancel and timeout are terminal; late recognition cannot overwrite them; concurrent send is refused',async()=>{
  for(const timeout of [false,true]) {
    const started=deferred(),late=deferred();const f=await fixture('audio',{recognize:()=>{started.resolve();return late.promise;},timeoutMs:timeout?60:3000});
    try {
      const pending=f.controller.send(request(f.dialogue.id));await started.promise;
      assert.throws(()=>f.controller.send(request(f.dialogue.id)),/Дождитесь/);
      const stopped=timeout?new Promise(r=>setTimeout(r,90)):f.controller.cancel();
      // The real Python engine rejects on dispose; this fixture emulates a late result instead.
      if(timeout) await stopped;
      late.resolve(result('поздняя расшифровка'));await pending;await stopped;
      const turn=f.store.get(f.dialogue.id).turns[0];assert.equal(turn.status,timeout?'failed':'cancelled');assert.equal(turn.transcript,'');assert.equal(turn.reply,'');assert.equal(f.tts.length,0);
    } finally {await f.close();}
  }
});

test('all completed pairs survive beyond six turns in both input modes; new dialogue is isolated',async()=>{
 for (const mode of ['asr','audio']) {
  let count=0; const f=await fixture(mode,{recognize:async()=>result(`Подсказка ${++count}`)});
  try {
    for(let i=0;i<10;i++) await f.controller.send(request(f.dialogue.id));
    assert.equal(f.calls.at(-1).messages.length,20);
    assert.equal(f.store.get(f.dialogue.id).turns.at(-1).environment.contextTurnIds.length,9);
    if(mode==='asr') assert.equal(f.calls.at(-1).messages[1].content,'Подсказка 1');
    else assert.equal(f.calls.at(-1).messages[1].content[0].type,'input_audio');
    const next=f.store.create({...defaultDialogueConfig,mode:'asr'});await f.controller.send(request(next.id));
    assert.equal(f.calls.at(-1).messages.length,2);assert.equal(f.store.get(f.dialogue.id).count,10);
  } finally {await f.close();}
 }
});

test('generation/context errors preserve WAV and details across restart, do not publish replies or enter later history',async()=>{
 for (const kind of ['generation','context']) {
  let fail=false;const f=await fixture('audio',{generate:async()=>{if(fail)throw new RemoteChatError(kind,'Native diagnostic');return result('Успешный ответ')}});
  try {
    await f.controller.send(request(f.dialogue.id));fail=true;
    await f.controller.send(request(f.dialogue.id));
    const failed=f.store.get(f.dialogue.id).turns[1];assert.equal(failed.status,'failed');assert.equal(failed.reply,'');
    assert.equal(failed.failure.kind,kind);assert.equal(failed.failure.details,'Native diagnostic');assert.match(failed.error,/сохранен/);
    assert.ok((await f.store.audio(f.dialogue.id,failed.id)).bytes.length>0);assert.equal(f.tts.length,1);
    fail=false;await f.controller.send(request(f.dialogue.id));assert.equal(f.calls.at(-1).messages.length,4);
    assert.equal(f.controller.status().busy,false);
    const reopened=await DialogueStore.open(f.dir);assert.equal(reopened.get(f.dialogue.id).turns[1].failure.kind,kind);reopened.close();
  } finally {await f.close();}
 }
});

test('store accepts more than 200 turns instead of imposing an arbitrary context limit',async()=>{
 const f=await fixture();try {
  const first=await f.store.add(request(f.dialogue.id));first.status='failed';f.store.update(first);
  for(let i=1;i<200;i++) { const id=randomUUID();f.store.db.prepare('INSERT INTO turns VALUES (?,?,?)').run(id,f.dialogue.id,JSON.stringify({...first,id})); }
  const added=await f.store.add(request(f.dialogue.id));assert.ok(added.id);assert.equal(f.store.get(f.dialogue.id).count,201);
 } finally {await f.close();}
});

test('WAV hash is immutable, invalid capture/config/IDs are rejected; unfinished turns recover on restart',async()=>{
  const f=await fixture();
  try {
    assert.throws(()=>f.store.create({...defaultDialogueConfig,mode:'bad'}));assert.throws(()=>f.store.get('../catalog.sqlite'));
    assert.throws(()=>f.controller.send({...request(f.dialogue.id),wav:new Uint8Array(10)}));
    const turn=await f.store.add(request(f.dialogue.id));const source=await f.store.audio(f.dialogue.id,turn.id);
    await writeFile(source.audioPath,Buffer.alloc(100));await assert.rejects(f.store.audio(f.dialogue.id,turn.id),/изменён/);
    f.store.close();const store=await DialogueStore.open(f.dir);assert.equal(store.get(f.dialogue.id).turns[0].status,'interrupted');store.close();
  } finally {await f.controller.dispose();}
});

test('bad audio is refused before creating a turn or loading engines; empty ASR does not veto valid Omni audio',async()=>{
  const f=await fixture('audio',{recognize:async()=>result('')});
  try {
    for (const samples of [new Float32Array(1451).fill(.1),new Float32Array(7999).fill(.1),new Float32Array(8000)]) {
      assert.throws(()=>f.controller.send({...request(f.dialogue.id),wav:new Uint8Array(encodeWav([samples],16000))}),/Запись не принята/);
    }
    assert.equal(f.store.get(f.dialogue.id).count,0);assert.equal(f.calls.length,0);assert.equal(f.controller.status().busy,false);
    await f.controller.send(request(f.dialogue.id));
    assert.equal(f.store.get(f.dialogue.id).turns[0].status,'completed');assert.equal(f.calls.length,1);
  } finally {await f.close();}
});

test('thoughts survive a restart and full history; replay depends on the profile and original connection',async()=>{
 const replay={...deepseekProfile,reasoningReplay:'reasoning_content'};
 let n=0;const f=await fixture('asr',{profile:replay,generate:async()=>({...result('Ответ '+(++n)),reasoning_content:' \nМысли '+n+'\n '})});
 try{
  for(let i=0;i<9;i++)await f.controller.send(request(f.dialogue.id));
  const assistants=f.calls.at(-1).messages.filter(m=>m.role==='assistant');assert.equal(assistants.length,8);
  assert.deepEqual(assistants.map(m=>m.reasoning_content),Array.from({length:8},(_,i)=>' \nМысли '+(i+1)+'\n '));
  assert.ok(remoteChatRequest(f.calls.at(-1).messages,deepseekProfile).messages.every(m=>!Object.hasOwn(m,'reasoning_content')));
  assert.equal(remoteChatRequest(f.calls.at(-1).messages,replay).messages[2].reasoning_content,' \nМысли 1\n ');
  const reopened=await DialogueStore.open(f.dir),restored=reopened.get(f.dialogue.id);assert.equal(restored.turns[8].reasoning_content,' \nМысли 9\n ');reopened.close();
  const calls=[];const controller=new ConversationController(f.store,root,{asr:()=>({transcribe:async()=>result('Следующая подсказка'),dispose(){}}),chat:()=>({chat:async input=>{calls.push(input);return{...result('После restart'),reasoning_content:'новые мысли'}},dispose(){}})});
  await controller.send(request(f.dialogue.id));assert.equal(calls[0].messages.filter(m=>m.role==='assistant').at(-1).reasoning_content,' \nМысли 9\n ');await controller.dispose();
  f.store.updateConnection(f.dialogue.id,{...defaultDialogueConfig,mode:'asr',profile:{...gemmaProfile,reasoningReplay:'reasoning_content'}});
  await f.controller.send(request(f.dialogue.id));
  assert.ok(f.calls.at(-1).messages.every(m=>m.reasoning_content===undefined));
  assert.equal(f.calls.at(-1).messages.filter(m=>m.role==='assistant').length,10);
  assert.equal(f.store.get(f.dialogue.id).turns[0].reasoning_content,' \nМысли 1\n ');
 }finally{await f.close();}
});

test('remote ASR judge gate precedes paid call; plain replies remain valid without reasoning',async()=>{
 const denied=await fixture('asr',{profile:deepseekProfile,judge:{evaluate:async()=>({allow:false,status:'checked',reason:'Нельзя'})}});
 try{await denied.controller.send(request(denied.dialogue.id));assert.equal(denied.calls.length,0);}finally{await denied.close();}
 let missing=true;const details=[{type:'reasoning.text',text:'сохранено'}];
 const f=await fixture('asr',{profile:deepseekProfile,generate:async()=>missing?result('Ответ'):{...result('ОК'),reasoning_details:details}});
 try{await f.controller.send(request(f.dialogue.id));const first=f.store.get(f.dialogue.id).turns[0];assert.equal(first.status,'completed');assert.equal(first.reply,'Ответ');assert.equal(first.reasoning_content,undefined);assert.equal(f.tts.length,1);
  missing=false;await f.controller.send(request(f.dialogue.id));assert.equal(f.calls.at(-1).messages.length,4);assert.deepEqual(f.store.get(f.dialogue.id).turns[1].reasoning_details,details);
 }finally{await f.close();}
});

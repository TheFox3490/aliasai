const test=require('node:test'),assert=require('node:assert/strict');
const {mkdir,writeFile}=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {HttpChatEngine,RemoteChatError,readRemoteCredentials,remoteChatRequest,parseRemoteChatResponse}=require('../dist-electron/electron/remote-chat.cjs');
const {reasoningDisplay}=require('../dist-electron/shared/reasoning.js');
const {DatabaseSync}=require('node:sqlite');
const {ModelProfiles}=require('../dist-electron/electron/model-profiles.cjs');
const {deepseekModelId,validateDialogueConfig,defaultDialogueConfig}=require('../dist-electron/shared/dialogue.js');
const {deepseekProfile,gemmaProfile,grokStt2Id,grokTtsId}=require('../dist-electron/shared/model-profiles.js');
const key='sk-fixture-secret-12345',credentials=async()=>({key,endpoint:'https://fixture.invalid/api/v1/chat/completions'});
const response=(message={content:'Ответ',reasoning:'  Мысли\nкак есть  '},extra={})=>({model:deepseekModelId,provider:'Fixture',choices:[{finish_reason:'stop',message:{role:'assistant',...message}}],usage:{prompt_tokens:10,completion_tokens:20,completion_tokens_details:{reasoning_tokens:15}},...extra});
const messages=[{role:'system',content:'Игра'},{role:'user',content:'Подсказка'}];

test('profile migration removes local launch fields and preserves saved secrets and generation settings',async()=>{
 const dir=path.resolve('artifacts',`model-migration-${randomUUID()}`);await mkdir(dir,{recursive:true});
 const file=path.join(dir,'models.sqlite'),db=new DatabaseSync(file),secret=Buffer.from('encrypted fixture');
 db.exec('CREATE TABLE models (id TEXT PRIMARY KEY, data TEXT NOT NULL, secret BLOB)');
 const insert=db.prepare('INSERT INTO models VALUES (?,?,?)');
 const {thinkingFormat,maxTokens,normalizationMaxTokens,...legacy}=deepseekProfile;
 insert.run(deepseekProfile.id,JSON.stringify({...legacy,kind:'http',endpoint:'https://routerai.ru/api/v1/chat/completions',reasoning:'preserve',maxTokens:9000,reasoningEffort:'low'}),secret);
 insert.run('old',JSON.stringify({id:'old',kind:'managed',name:'Old',model:'old',contextSize:4096,audio:false,reasoning:'none',backend:'cpu',gguf:'old.gguf',projector:'old-mmproj.gguf'}),null);
 db.close();
 const store=new ModelProfiles(dir,'.',{decrypt:async value=>{assert.deepEqual(value,secret);return key;}});
 try {
  const deepseek=store.get(deepseekProfile.id),old=store.get('old');
  assert.equal(deepseek.maxTokens,9000);assert.equal(deepseek.normalizationMaxTokens,16384);assert.equal(deepseek.reasoningEffort,'low');
  assert.equal(deepseek.thinkingFormat,'nested');assert.equal(deepseek.reasoningReplay,undefined);
  assert.equal((await store.credentials(deepseek)).key,key);
  assert.deepEqual(old,{id:'old',name:'Old',model:'old',contextSize:4096,audio:false});
 } finally {store.close();}
});

test('migrates implicit thinking switches in saved HTTP profiles', async () => {
 const dir = path.resolve('artifacts', `thinking-migration-${randomUUID()}`);
 await mkdir(dir, { recursive: true });
 const db = new DatabaseSync(path.join(dir, 'models.sqlite'));
 db.exec('CREATE TABLE models (id TEXT PRIMARY KEY, data TEXT NOT NULL, secret BLOB); PRAGMA user_version=1');
 const insert = db.prepare('INSERT INTO models (id,data) VALUES (?,?)');
 for (const profile of [
  { ...gemmaProfile, reasoningEffort: 'none', normalizationReasoningEffort: 'omit' },
  { ...gemmaProfile, id: 'qwen', thinkingFormat: 'qwen-template', reasoningEffort: 'low', normalizationReasoningEffort: 'on', reasoningReplay: 'reasoning_content' },
  { ...deepseekProfile, id: 'deepseek-direct', thinkingFormat: 'deepseek', reasoningEffort: 'none', normalizationReasoningEffort: 'max' },
 ]) insert.run(profile.id, JSON.stringify(profile));
 db.close();
 const store = new ModelProfiles(dir, '.', {});
 try {
  assert.deepEqual(remoteChatRequest(messages, store.get(gemmaProfile.id)).chat_template_kwargs, { enable_thinking: false });
  const qwen = store.get('qwen');
  assert.deepEqual(remoteChatRequest(messages, qwen).chat_template_kwargs, { enable_thinking: true, preserve_thinking: true });
  assert.equal(qwen.reasoningEffort, 'low');
  assert.equal(qwen.normalizationThinkingEnabled, true);
  assert.equal(qwen.normalizationReasoningEffort, undefined);
  const direct = store.get('deepseek-direct');
  assert.deepEqual(remoteChatRequest(messages, direct).thinking, { type: 'disabled' });
  assert.equal(direct.reasoningEffort, undefined);
  assert.equal(direct.normalizationThinkingEnabled, true);
  assert.equal(direct.normalizationReasoningEffort, 'max');
  assert.equal(direct.temperature, undefined);
 } finally { store.close(); }
});

test('credentials stay server-side; endpoint is HTTPS without redirects/query credentials',async()=>{
 const dir=path.resolve('artifacts',`remote-unit-${randomUUID()}`);await mkdir(dir,{recursive:true});
 await writeFile(path.join(dir,'remote-api.txt'),key+'\r\nhttps://fixture.invalid/api/v1\r\n');
 assert.deepEqual(await readRemoteCredentials(dir),{key,endpoint:'https://fixture.invalid/api/v1/chat/completions'});
 for(const endpoint of ['http://fixture.invalid/api','https://name:pass@fixture.invalid/api','https://fixture.invalid/api?key=secret']){
  await writeFile(path.join(dir,'remote-api.txt'),key+'\n'+endpoint);await assert.rejects(readRemoteCredentials(dir),RemoteChatError);
 }
});

test('Grok speech profiles reuse RouterAI credentials on the RouterAI origin only', async () => {
 const dir = path.resolve('artifacts', `grok-profiles-${randomUUID()}`);
 await mkdir(dir, { recursive: true });
 await writeFile(path.join(dir, 'remote-api.txt'), key + '\nhttps://routerai.ru/api/v1\n');
 const store = new ModelProfiles(dir, dir, {});
 try {
  const stt = store.get(grokStt2Id), tts = store.get(grokTtsId);
  assert.equal(stt.model, 'x-ai/grok-stt-2.0');
  assert.equal(tts.model, 'x-ai/grok-voice-tts-1.0');
  assert.equal(tts.voice, 'eve');
  assert.equal(tts.format, 'mp3');
  for (const profile of [stt, tts]) assert.deepEqual(await store.credentials(profile), { endpoint: profile.endpoint, key });
  const moved = await store.save({ ...tts, endpoint: 'https://fixture.invalid/api/v1' });
  assert.equal((await store.credentials(moved)).key, '');
 } finally { store.close(); }
});

test('reasoning is parsed independently of history policy, including structured blocks',()=>{
 const raw=response();const parsed=parseRemoteChatResponse(raw);assert.equal(parsed.reasoning_content,raw.choices[0].message.reasoning);assert.equal(parsed.text,'Ответ');
 const canonical=parseRemoteChatResponse(response({content:' Ответ ',reasoning_content:'\ncanonical\n',reasoning:'other'}));assert.equal(canonical.reasoning_content,'\ncanonical\n');
 const details=[{type:'reasoning.summary',summary:'Сводка'},{type:'reasoning.encrypted',data:'opaque'},{text:'Сводка'}];
 const structured=parseRemoteChatResponse(response({content:'Ответ',reasoning_details:details}));
 assert.deepEqual(structured.reasoning_details,details);assert.equal(reasoningDisplay(structured),'Сводка');
 assert.equal(reasoningDisplay({...structured,reasoning_content:'Текст'}),'Текст');
 const history=[...messages,{role:'assistant',content:parsed.text,reasoning_content:parsed.reasoning_content,reasoning_details:details},{role:'user',content:'Следующая'}];
 const request=remoteChatRequest(history,deepseekProfile);
 assert.deepEqual(request.messages[2],{role:'assistant',content:'Ответ'});
 assert.equal(request.max_tokens,16384);assert.equal(request.reasoning,undefined);
 assert.deepEqual(remoteChatRequest(history,{...deepseekProfile,reasoningReplay:'reasoning_details'}).messages[2].reasoning_details,details);
 assert.equal(remoteChatRequest(history,{...deepseekProfile,reasoningReplay:'reasoning'}).messages[2].reasoning,parsed.reasoning_content);
 assert.equal(parseRemoteChatResponse(response({content:'Без мыслей'})).text,'Без мыслей');
 for(const bad of [response({content:'',reasoning:'мысли'}),response({content:'Ответ',reasoning:'мысли',tool_calls:[{}]}),response(undefined,{choices:[{finish_reason:'length',message:{content:'частично',reasoning:'мысли'}}]})])assert.throws(()=>parseRemoteChatResponse(bad),RemoteChatError);
});

test('independent normalization gets its own budget and accepts a final answer without preserved reasoning',async()=>{
 let body;
 const engine=new HttpChatEngine({...deepseekProfile,normalizationReasoningEffort:'low',reasoningReplay:'reasoning_content'},credentials,async(_url,options)=>{
  body=JSON.parse(options.body);
  return new Response(JSON.stringify(response({content:'Подготовленный текст'})));
 });
 try {
  const result=await engine.chat({requestId:'normalization',messages:[...messages,{role:'assistant',content:'Ответ',reasoning_content:'Не отправлять'}],independent:true},()=>{});
  assert.equal(body.max_tokens,16384);
  assert.equal(body.reasoning.effort,'low');
  assert.equal(body.messages[2].reasoning_content,undefined);
  assert.equal(result.text,'Подготовленный текст');
 } finally {engine.dispose();}
});

test('thinking fields and temperatures are explicit and independent for reply and normalization',()=>{
 const settings={...deepseekProfile,maxTokens:9000,normalizationMaxTokens:12000,normalizationReasoningEffort:'high',temperature:0,normalizationTemperature:0.6};
 const reply=remoteChatRequest(messages,settings);
 const normalization=remoteChatRequest(messages,settings,undefined,true);
 assert.equal(reply.max_tokens,9000);
 assert.equal(normalization.max_tokens,12000);
 assert.equal(reply.temperature,0);
 assert.equal(normalization.temperature,0.6);
 assert.ok(!Object.hasOwn(reply,'reasoning') && !Object.hasOwn(reply,'reasoning_effort'));
 assert.equal(normalization.reasoning.effort,'high');
 const local=remoteChatRequest(messages,gemmaProfile);
 assert.equal(local.max_tokens,512);
 assert.ok(!Object.hasOwn(local,'reasoning') && !Object.hasOwn(local,'reasoning_effort') && !Object.hasOwn(local,'include_reasoning'));
 assert.equal(Object.hasOwn(local, 'temperature'), false);
 assert.deepEqual(remoteChatRequest(messages,{...gemmaProfile,thinkingEnabled:false}).chat_template_kwargs,{enable_thinking:false});
 const qwen={...gemmaProfile,model:'qwen',thinkingFormat:'qwen-template',reasoningReplay:'reasoning_content'};
 const effortOnly=remoteChatRequest(messages,{...qwen,reasoningEffort:'xhigh'});
 assert.equal(effortOnly.chat_template_kwargs,undefined);
 assert.equal(effortOnly.reasoning_effort,'xhigh');
 const toggleOnly=remoteChatRequest(messages,{...qwen,thinkingEnabled:true,preserveThinking:false});
 assert.deepEqual(toggleOnly.chat_template_kwargs,{enable_thinking:true,preserve_thinking:false});
 assert.equal(toggleOnly.reasoning_effort,undefined);
 assert.deepEqual(remoteChatRequest(messages,{...qwen,preserveThinking:true}).chat_template_kwargs,{preserve_thinking:true});
 const direct={...deepseekProfile,thinkingFormat:'deepseek',thinkingEnabled:true,normalizationReasoningEffort:'none'};
 assert.deepEqual(remoteChatRequest(messages,direct).thinking,{type:'enabled'});
 assert.equal(remoteChatRequest(messages,direct).reasoning_effort,undefined);
 assert.equal(remoteChatRequest(messages,direct,undefined,true).thinking,undefined);
 assert.equal(remoteChatRequest(messages,direct,undefined,true).reasoning_effort,'none');
});

test('validates and persists optional token limits and independent sampling settings', async () => {
 const dir = path.resolve('artifacts', `sampling-profile-${randomUUID()}`);
 await mkdir(dir, { recursive: true });
 const store = new ModelProfiles(dir, '.', {});
 const input = { name: 'Sampling', model: 'fixture', endpoint: 'http://127.0.0.1:8080/v1',
  audio: false, contextSize: 8192, maxTokens: null, sampling: { top_k: 0, frequency_penalty: -0.5 },
  normalizationMaxTokens: 8192, normalizationSampling: { min_p: 0.1 } };
 try {
  await assert.rejects(store.save({ ...input, temperature: 99999 }), /Температура/);
  await assert.rejects(store.save({ ...input, sampling: { top_p: 1.01 } }), /top_p/);
  await assert.rejects(store.save({ ...input, sampling: { top_k: 2.5 } }), /top_k/);
  await assert.rejects(store.save({ ...input, sampling: { top_k: 99999 } }), /top_k/);
  await assert.rejects(store.save({ ...input, normalizationSampling: { repeat_last_n: 99999 } }), /repeat_last_n/);
  await assert.rejects(store.save({ ...input, sampling: { repeat_penalty: 0 } }), /repeat_penalty/);
  await assert.rejects(store.save({ ...input, sampling: { stream: 1 } }), /stream/);
  const { id } = await store.save(input);
  const profile = store.get(id);
  assert.equal(profile.maxTokens, null);
  const reply = remoteChatRequest(messages, profile);
  assert.equal(Object.hasOwn(reply, 'max_tokens'), false);
  assert.equal(reply.top_k, 0);
  assert.equal(reply.frequency_penalty, -0.5);
  assert.equal(Object.hasOwn(reply, 'min_p'), false);
  const normalization = remoteChatRequest(messages, profile, undefined, true);
  assert.equal(normalization.max_tokens, 8192);
  assert.equal(normalization.min_p, 0.1);
  assert.equal(Object.hasOwn(normalization, 'top_k'), false);
  assert.equal(remoteChatRequest(messages, profile, 512).max_tokens, 512);
  const legacy = remoteChatRequest(messages, { ...profile, sampling: { top_k: 99999, repeat_last_n: -1, seed: 99999 } });
  assert.equal(Object.hasOwn(legacy, 'top_k'), false);
  assert.equal(Object.hasOwn(legacy, 'repeat_last_n'), false);
  assert.equal(legacy.seed, 99999);
 } finally { store.close(); }
});

test('text-only profile refuses audio before HTTP',async()=>{
 assert.doesNotThrow(()=>validateDialogueConfig(defaultDialogueConfig));
 assert.throws(()=>validateDialogueConfig({...defaultDialogueConfig,profile:deepseekProfile,mode:'audio'}),/только текст/);
 let calls=0;const engine=new HttpChatEngine(deepseekProfile,credentials,async()=>{calls++;throw Error('must not call')});
 try{await assert.rejects(engine.chat({requestId:'x',messages:[{role:'user',content:[{type:'input_audio',input_audio:{data:'secret-WAV',format:'wav'}}]}]},()=>{}),e=>e instanceof RemoteChatError&&e.details.includes('не принимает аудио'));assert.equal(calls,0);}finally{engine.dispose();}
});

test('wire contains text and exact reasoning only, key never reaches messages or metadata',async()=>{
 let request;const engine=new HttpChatEngine({...deepseekProfile,reasoningReplay:'reasoning_content'},credentials,async(url,options)=>{request={url,options,body:JSON.parse(options.body)};return new Response(JSON.stringify(response()));});
 try{
  const result=await engine.chat({requestId:'x',messages:[...messages,{role:'assistant',content:'Прошлый',reasoning_content:'старые мысли'},{role:'user',content:'Новая подсказка'}]},()=>{});
  assert.equal(request.options.redirect,'error');assert.equal(request.options.headers.Authorization,'Bearer '+key);
  assert.equal(request.body.messages[2].reasoning_content,'старые мысли');assert.ok(!request.options.body.includes(key));
  assert.equal(result.reasoning_content,'  Мысли\nкак есть  ');assert.equal(result.environment.reasoningInputMessages,1);assert.equal(result.environment.reasoningInputHashes.length,1);
  assert.ok(!JSON.stringify(result.environment).includes(key));assert.equal(result.environment.usage.completion_tokens_details.reasoning_tokens,15);
 }finally{engine.dispose();}
});

test('HTTP errors redact credentials, distinguish context and have no automatic paid retry',async()=>{
 for(const context of [false,true]){
  let calls=0;const engine=new HttpChatEngine(deepseekProfile,credentials,async()=>{calls++;return new Response(JSON.stringify({error:{message:key+' Bearer '+key,type:context?'context_length_exceeded':'insufficient_balance'}}),{status:context?400:402});});
  try{await assert.rejects(engine.chat({requestId:'x',messages},()=>{}),e=>{assert.equal(e.kind,context?'context':'generation');assert.ok(!e.details.includes(key));return true;});assert.equal(calls,1);}finally{engine.dispose();}
 }
});

test('dispose cancels remote request; a late credentials read cannot send HTTP',async()=>{
 let ready;const started=new Promise(r=>ready=r);const engine=new HttpChatEngine(deepseekProfile,credentials,async(_url,options)=>{ready();return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));});
 const pending=engine.chat({requestId:'x',messages},()=>{});await started;engine.dispose();await assert.rejects(pending,RemoteChatError);
 let release,entered,calls=0;const credentialReady=new Promise(r=>entered=r);const late=new HttpChatEngine(deepseekProfile,async()=>{entered();return new Promise(r=>release=r)},async()=>{calls++;throw Error('unexpected')});
 const waiting=late.chat({requestId:'x',messages},()=>{});await credentialReady;late.dispose();release(await credentials());await assert.rejects(waiting,RemoteChatError);assert.equal(calls,0);
});

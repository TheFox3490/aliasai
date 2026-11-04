const test=require('node:test'),assert=require('node:assert/strict');
const {mkdir,writeFile}=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {RouterChatEngine,RemoteChatError,readRemoteCredentials,remoteChatRequest,parseRemoteChatResponse}=require('../dist-electron/electron/remote-chat.cjs');
const {deepseekModelId,validateDialogueConfig,defaultDialogueConfig}=require('../dist-electron/shared/dialogue.js');
const {deepseekProfile,gemmaProfile}=require('../dist-electron/shared/model-profiles.js');
const key='sk-fixture-secret-12345',credentials=async()=>({key,endpoint:'https://fixture.invalid/api/v1/chat/completions'});
const response=(message={content:'Ответ',reasoning:'  Мысли\nкак есть  '},extra={})=>({model:deepseekModelId,provider:'Fixture',choices:[{finish_reason:'stop',message:{role:'assistant',...message}}],usage:{prompt_tokens:10,completion_tokens:20,completion_tokens_details:{reasoning_tokens:15}},...extra});
const messages=[{role:'system',content:'Игра'},{role:'user',content:'Подсказка'}];

test('credentials stay server-side; endpoint is HTTPS without redirects/query credentials',async()=>{
 const dir=path.resolve('artifacts',`remote-unit-${randomUUID()}`);await mkdir(dir,{recursive:true});
 await writeFile(path.join(dir,'remote-api.txt'),key+'\r\nhttps://fixture.invalid/api/v1\r\n');
 assert.deepEqual(await readRemoteCredentials(dir),{key,endpoint:'https://fixture.invalid/api/v1/chat/completions'});
 for(const endpoint of ['http://fixture.invalid/api','https://name:pass@fixture.invalid/api','https://fixture.invalid/api?key=secret']){
  await writeFile(path.join(dir,'remote-api.txt'),key+'\n'+endpoint);await assert.rejects(readRemoteCredentials(dir),RemoteChatError);
 }
});

test('reasoning is preserved exactly in reasoning_content; only final content becomes reply',()=>{
 const raw=response();const parsed=parseRemoteChatResponse(raw);assert.equal(parsed.reasoning_content,raw.choices[0].message.reasoning);assert.equal(parsed.text,'Ответ');
 const canonical=parseRemoteChatResponse(response({content:' Ответ ',reasoning_content:'\ncanonical\n',reasoning:'other'}));assert.equal(canonical.reasoning_content,'\ncanonical\n');
 const request=remoteChatRequest([...messages,{role:'assistant',content:parsed.text,reasoning_content:parsed.reasoning_content},{role:'user',content:'Следующая'}]);
 assert.equal(request.messages[2].reasoning_content,'  Мысли\nкак есть  ');assert.equal(request.messages[2].content,'Ответ');
 assert.equal(request.max_tokens,16384);assert.equal(request.include_reasoning,true);assert.equal(request.reasoning.effort,'high');
 for(const bad of [response({content:'Без мыслей'}),response({content:'',reasoning:'мысли'}),response({content:'Ответ',reasoning:'мысли',tool_calls:[{}]}),response(undefined,{model:'different'}),response(undefined,{choices:[{finish_reason:'length',message:{content:'частично',reasoning:'мысли'}}]})])assert.throws(()=>parseRemoteChatResponse(bad),RemoteChatError);
});

test('independent normalization gets its own budget and accepts a final answer without preserved reasoning',async()=>{
 let body;
 const engine=new RouterChatEngine('.',async(_url,options)=>{
  body=JSON.parse(options.body);
  return new Response(JSON.stringify(response({content:'Подготовленный текст'})));
 },credentials);
 try {
  const result=await engine.chat({requestId:'normalization',messages,independent:true},()=>{});
  assert.equal(body.max_tokens,16384);
  assert.equal(body.reasoning.effort,'low');
  assert.equal(body.include_reasoning,true);
  assert.equal(result.text,'Подготовленный текст');
 } finally {engine.dispose();}
});

test('profile limits and effort are independent, and omit sends no effort field',()=>{
 const settings={...deepseekProfile,maxTokens:9000,normalizationMaxTokens:12000,reasoningEffort:'omit',normalizationReasoningEffort:'high'};
 const reply=remoteChatRequest(messages,settings);
 const normalization=remoteChatRequest(messages,settings,undefined,true);
 assert.equal(reply.max_tokens,9000);
 assert.equal(normalization.max_tokens,12000);
 assert.ok(!Object.hasOwn(reply,'reasoning') && !Object.hasOwn(reply,'reasoning_effort'));
 assert.equal(reply.include_reasoning,true);
 assert.equal(normalization.reasoning.effort,'high');
 const local=remoteChatRequest(messages,gemmaProfile);
 assert.equal(local.max_tokens,512);
 assert.ok(!Object.hasOwn(local,'reasoning') && !Object.hasOwn(local,'reasoning_effort') && !Object.hasOwn(local,'include_reasoning'));
 assert.equal(remoteChatRequest(messages,{...gemmaProfile,reasoningEffort:'none'}).reasoning_effort,'none');
});

test('remote mode refuses audio before HTTP; legacy configs still mean Gemma',async()=>{
 assert.doesNotThrow(()=>validateDialogueConfig(defaultDialogueConfig));
 assert.throws(()=>validateDialogueConfig({...defaultDialogueConfig,model:deepseekModelId,mode:'audio'}),/только текст/);
 let calls=0;const engine=new RouterChatEngine('.',async()=>{calls++;throw Error('must not call')},credentials);
 try{await assert.rejects(engine.chat({requestId:'x',messages:[{role:'user',content:[{type:'input_audio',input_audio:{data:'secret-WAV',format:'wav'}}]}]},()=>{}),/DeepSeek/);assert.equal(calls,0);}finally{engine.dispose();}
});

test('wire contains text and exact reasoning only, key never reaches messages or metadata',async()=>{
 let request;const engine=new RouterChatEngine('.',async(url,options)=>{request={url,options,body:JSON.parse(options.body)};return new Response(JSON.stringify(response()));},credentials);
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
  let calls=0;const engine=new RouterChatEngine('.',async()=>{calls++;return new Response(JSON.stringify({error:{message:key+' Bearer '+key,type:context?'context_length_exceeded':'insufficient_balance'}}),{status:context?400:402});},credentials);
  try{await assert.rejects(engine.chat({requestId:'x',messages},()=>{}),e=>{assert.equal(e.kind,context?'context':'generation');assert.ok(!e.details.includes(key));return true;});assert.equal(calls,1);}finally{engine.dispose();}
 }
});

test('dispose cancels remote request; a late credentials read cannot send HTTP',async()=>{
 let ready;const started=new Promise(r=>ready=r);const engine=new RouterChatEngine('.',async(_url,options)=>{ready();return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));},credentials);
 const pending=engine.chat({requestId:'x',messages},()=>{});await started;engine.dispose();await assert.rejects(pending,RemoteChatError);
 let release,entered,calls=0;const credentialReady=new Promise(r=>entered=r);const late=new RouterChatEngine('.',async()=>{calls++;throw Error('unexpected')},async()=>{entered();return new Promise(r=>release=r)});
 const waiting=late.chat({requestId:'x',messages},()=>{});await credentialReady;late.dispose();release(await credentials());await assert.rejects(waiting,RemoteChatError);assert.equal(calls,0);
});

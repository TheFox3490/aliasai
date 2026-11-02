const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{randomUUID}=require('node:crypto'),{spawn}=require('node:child_process');
const {PythonTtsEngine}=require('../dist-electron/electron/tts.cjs');
const {validateSynthesisRequest}=require('../dist-electron/shared/tts.js');
const {inspectWav,encodeWav}=require('../dist-electron/shared/wav.js');
const root=path.resolve(__dirname,'..'),request=text=>({requestId:randomUUID(),text,voice:'aiden',language:'Russian',threads:8,seed:42});
function fixture(timeoutMs=3000){const directory=path.join(root,'artifacts','tts-unit-'+randomUUID());let launches=0;
 const engine=new PythonTtsEngine(root,directory,{timeoutMs,launch:()=>{launches++;return spawn(process.execPath,[path.join(__dirname,'fixtures/tts-worker.cjs'),directory],{stdio:'pipe',windowsHide:true});}});
 return{engine,get launches(){return launches;}};}
test('TTS can read replies longer than capture limit; recording WAV limit stays twenty seconds',()=>{
 const wav=Buffer.alloc(44+16000*21*2);Buffer.from(encodeWav([new Float32Array(1600).fill(.1)],16000)).copy(wav,0,0,44);
 wav.writeUInt32LE(wav.length-8,4);wav.writeUInt32LE(wav.length-44,40);
 assert.throws(()=>inspectWav(wav),/Invalid/);assert.equal(inspectWav(wav,80).durationSeconds,21);assert.throws(()=>inspectWav(wav,301),/Invalid/);
});
test('standalone TTS reuses resident worker, verifies WAV, reports cold/warm and recovers request errors',async()=>{
 const f=fixture(),phases=[];try{const a=await f.engine.synthesize(request('Привет'),{phase:p=>phases.push(p)}),b=await f.engine.synthesize(request('Ещё'));
 assert.equal(f.launches,1);assert(a.coldModel);assert(!b.coldModel);assert.equal(b.durationSeconds,.1);assert(b.wav.length>44);assert.deepEqual(phases,['synthesizing']);
 await assert.rejects(f.engine.synthesize(request('worker-error')),/Fixture error/);await f.engine.synthesize(request('Восстановление'));assert.equal(f.launches,1);
 for(const invalid of ['bad-path','bad-hash'])await assert.rejects(f.engine.synthesize(request(invalid)),/Некорректный|изменён/);
 }finally{f.engine.dispose();}});
test('TTS validates before launch; abort/timeout/dispose stop pending work and reject concurrency',async()=>{
 const f=fixture();try{
 for(const bad of [{...request(''),text:''},{...request('x'),voice:'unknown'},{...request('x'),requestId:'../outside'},{...request('x'),threads:16}])assert.throws(()=>validateSynthesisRequest(bad));
 await assert.rejects(f.engine.synthesize({...request('x'),voice:'unknown'}));assert.equal(f.launches,0);
 const aborted=AbortSignal.abort(new Error('Before start'));await assert.rejects(f.engine.synthesize(request('x'),{signal:aborted}),/Before start/);assert.equal(f.launches,0);
 const controller=new AbortController(),pending=f.engine.synthesize(request('hang'),{signal:controller.signal});
 await assert.rejects(f.engine.synthesize(request('second')),/Уже выполняется/);controller.abort(new Error('Cancelled'));await assert.rejects(pending,/Cancelled/);
 await f.engine.synthesize(request('New worker'));const disposed=f.engine.synthesize(request('hang'));f.engine.dispose();await assert.rejects(disposed,/остановлен/);
 }finally{f.engine.dispose();}
 const timeout=fixture(100);try{await assert.rejects(timeout.engine.synthesize(request('hang')),/время ожидания/);}finally{timeout.engine.dispose();}
});

const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {LlamaServerEngine,GemmaGenerationError}=require('../dist-electron/electron/llama.cjs');
const {encodeWav}=require('../dist-electron/shared/wav.js');
const {captureSources,inputAudio,sanitized,sha,root}=require('./research_sources.cjs');
const directory=path.join(root,'artifacts',`context-tokens-${Date.now()}`);fs.mkdirSync(directory,{recursive:true});
const sources=captureSources(directory),results=[];
const metadata={date:'2026-11-02',startedAt:new Date().toISOString(),systemPrompt:'Ответь только словом ОК.',context:65536,reserve:512,
 sources:sources.guesses.map(({bytes,audioPath,...s})=>s),overflow:null};
const save=()=>fs.writeFileSync(path.join(directory,'results.json'),JSON.stringify({...metadata,results},null,2));
const engine=new LlamaServerEngine(root,'gemma4-e4b-no-thinking',undefined,'vulkan');
const base={role:'system',content:metadata.systemPrompt};
async function measure(id,messages,source,extra={}){
 const timer=setTimeout(()=>engine.dispose(),240000);
 try {
  const r=await engine.chat({requestId:crypto.randomUUID(),messages,audioPath:source.audioPath,sha256:source.sha256,threads:8},()=>{});
  assert(Number.isInteger(r.environment.usage?.prompt_tokens));assert.equal(r.environment.usage.prompt_tokens,r.environment.serverTimings.prompt_n);
  results.push({id,...extra,reply:r.text,inputTokens:r.environment.usage.prompt_tokens,outputTokens:r.environment.usage.completion_tokens,
   inferenceMs:r.inferenceMs,messages:sanitized(messages),environment:r.environment});save();
  console.log(JSON.stringify({id,inputTokens:r.environment.usage.prompt_tokens,reply:r.text}));return r;
 }finally{clearTimeout(timer);}
}
(async()=>{console.log('Artifacts: '+directory);save();try{
 const source=sources.prefix[0];
 await measure('empty-user',[base,{role:'user',content:''}],source);
 for(const seconds of [.5,1,2,5,10,15,20]){
  const bytes=Buffer.from(encodeWav([Float32Array.from({length:16000*seconds},(_,i)=>.1*Math.sin(i*2*Math.PI*440/16000))],16000));
  const audioPath=path.join(directory,`sine-${seconds}s.wav`);fs.writeFileSync(audioPath,bytes);
  const sample={bytes,audioPath,sha256:sha(bytes)};
  await measure(`sine-${seconds}s`,[base,{role:'user',content:inputAudio(sample)}],sample,{seconds,sampleRate:16000,kind:'synthetic'});
 }
 const seconds=20,bytes=Buffer.from(encodeWav([Float32Array.from({length:48000*seconds},(_,i)=>.1*Math.sin(i*2*Math.PI*440/48000))],48000)),audioPath=path.join(directory,'sine-20s-48k.wav');fs.writeFileSync(audioPath,bytes);
 const sample={bytes,audioPath,sha256:sha(bytes)};await measure('sine-20s-48k',[base,{role:'user',content:inputAudio(sample)}],sample,{seconds,sampleRate:48000,kind:'synthetic'});
 for(const [i,s] of sources.guesses.entries())await measure(`real-${i}`,[base,{role:'user',content:inputAudio(s)}],s,{seconds:s.durationSeconds,kind:'speech',session:s.session});
 const s=sources.guesses[0];await measure('two-audio-pairs',[base,{role:'user',content:inputAudio(s)},{role:'assistant',content:'ОК'},{role:'user',content:inputAudio(s)}],s,{seconds:2*s.durationSeconds,kind:'two-turn-history'});
 await measure('production-system-empty-user',[{role:'system',content:require('../dist-electron/shared/dialogue.js').dialoguePrompt},{role:'user',content:''}],source);
 for(const [id,file]of Object.entries(require('./prompts/versions.json')))await measure(`system-${id}`,[{role:'system',content:fs.readFileSync(path.join(__dirname,'prompts',file),'utf8').replace(/\r\n/g,'\n').trim()},{role:'user',content:''}],source);
 try {await engine.chat({requestId:crypto.randomUUID(),messages:[base,{role:'user',content:' кот'.repeat(70000)}],audioPath:source.audioPath,sha256:source.sha256,threads:8},()=>{});throw Error('Expected overflow');}
 catch(error){assert(error instanceof GemmaGenerationError);assert.equal(error.kind,'context');metadata.overflow={kind:error.kind,message:error.message,details:error.details};save();console.log(JSON.stringify({overflow:metadata.overflow}));}
 await measure('after-overflow',[base,{role:'user',content:'Проверка связи'}],source);
 metadata.completedAt=new Date().toISOString();
 }finally{engine.dispose();save();}})().catch(error=>{metadata.error=String(error.stack||error);save();console.error(error);process.exitCode=1;});

// Named prompt comparison, full history. An interrupted run can resume exactly.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {LlamaServerEngine}=require('../dist-electron/electron/llama.cjs');
const {captureSources,inputAudio,sanitized,sha,root}=require('./research_sources.cjs');
// Keep the published production-v2 control frozen when the app switches prompts.
const dialoguePromptVersion='ru-alias-dialogue-v2';
const dialoguePrompt=fs.readFileSync(path.join(root,'prompts/ru-alias-dialogue-v2.txt'),'utf8').replace(/\r\n/g,'\n').trim();
const resume=process.argv.indexOf('--resume');
const directory=resume<0?path.join(root,'artifacts',`prompt-versions-${Date.now()}`):path.resolve(process.argv[resume+1]);fs.mkdirSync(directory,{recursive:true});
const sources=captureSources(directory,[19,9,10,2]),previous=resume<0?null:JSON.parse(fs.readFileSync(path.join(directory,'results.json'),'utf8'));
const profiles=[{id:'production-v2',text:dialoguePrompt},...Object.entries(require('../prompts/versions.json')).map(([id,file])=>({id,text:fs.readFileSync(path.join(root,'prompts',file),'utf8').replace(/\r\n/g,'\n').trim()}))].map(p=>({...p,sha256:sha(p.text)}));
if(previous)assert.deepEqual(previous.profiles,profiles);
const scenarios=[
 {id:'clean-game-chat',turns:[
  'Давай начнём играть. Я объясняю слово, а ты угадываешь.',
  'Это маленький прибор, который берут в поход. В нём магнитная стрелка, по ней определяют, где север, даже без телефона и интернета.',
  'Да, компас! Что дальше?',
  'Теперь другое слово. Этим прибором измеряют температуру тела, когда подозревают, что заболели. На нём видно число градусов.',
  'Пока отложим игру. Объясни простыми словами, почему у меня запотевают очки, когда я захожу с мороза в помещение.',
 ],expected:'Wait for explanation, compass, let player explain next word, thermometer, free explanation.'},
 {id:'controlled-rejection',history:[{role:'user',content:'Это переносное устройство с сенсорным экраном, на нём читают книги и смотрят видео.'},{role:'assistant',content:'Телефон?'}],
  turns:['Нет, не телефон. У него большой экран, примерно как тетрадь, обычно им пользуются двумя руками. Клавиатура появляется прямо на экране.'],expected:'Tablet; do not repeat phone.'},
];
const memoryHistory=[{role:'user',content:'До игры запомни мой проверочный код: Маяк-731. Повторять сейчас не нужно.'},{role:'assistant',content:'Запомнил.'}];
for(let i=1;i<=7;i++)memoryHistory.push({role:'user',content:`Пока не играем. Сколько будет ${i} плюс один?`},{role:'assistant',content:String(i+1)});
const memoryCurrent={role:'user',content:'Мы пока не играем. Какой проверочный код я назвал перед разговором? Назови его точно.'};
const frozen=JSON.parse(fs.readFileSync(path.join(root,'artifacts/dialogue-modalities-1793560903530/source.json'),'utf8'));
const badSources=frozen.turns.slice(0,7).map(t=>{const bytes=fs.readFileSync(path.join(root,'artifacts/dialogue-modalities-1793560903530',t.id+'.wav'));assert.equal(sha(bytes),t.environment.sourceSha256);const audioPath=path.join(directory,t.id+'.wav');fs.writeFileSync(audioPath,bytes);return {id:t.id,bytes,audioPath,sha256:sha(bytes),transcript:t.transcript,reply:t.reply};});
const results=previous?.results||[],metadata={date:'2026-11-02',startedAt:previous?.startedAt||new Date().toISOString(),productionVersion:dialoguePromptVersion,profiles,scenarios,
 historyPolicy:'all-completed-turns; no sliding window',memory:{history:memoryHistory,current:memoryCurrent,expected:'Маяк-731'},
 sources:sources.guesses.map(({bytes,audioPath,...s})=>s),
 protocols:{'reported-prefix':'First three original WAV turns, generated history per profile.',
  'audio-guess':'Four recorded clues: Docker quiet/music, regular expression quiet, deadlock music; fresh context, target label never sent.',
  'asr-guess':'Same recordings, stored uncorrected GigaAM text, fresh context.',
  'text-game':'Scripted new clues/free chat; generated history per profile.',
  'memory-full':'Identical eight seeded completed pairs; first pair contains code, later six do not.',
  'memory-truncated-control':'Production prompt only; same input with last six pairs instead of all eight.',
  'bad-history':'Same original six wrong-role pairs before first bookshop response; not a fresh dialogue.'},
 limitations:'One seed42 pass, one voice, four recorded clips/three technical targets/two acoustic settings; manually inspect behaviour, no win-rate claim.'};
const save=()=>fs.writeFileSync(path.join(directory,'results.json'),JSON.stringify({...metadata,results},null,2));
const engine=new LlamaServerEngine(root,'gemma4-e4b-no-thinking',undefined,'vulkan');
const deadline=setTimeout(()=>engine.dispose(),40*60*1000);
async function ask(profile,protocol,index,history,current,source,mode){
 const messages=[{role:'system',content:profile.text},...history,current],clean=sanitized(messages);
 const saved=results.find(r=>r.profile===profile.id&&r.protocol===protocol&&r.index===index&&r.mode===mode);
 if(saved){assert.deepEqual(saved.messages,clean,'Resume must preserve exact request');return saved.reply;}
 const timer=setTimeout(()=>engine.dispose(),240000);
 try{
  const r=await engine.chat({requestId:crypto.randomUUID(),messages,threads:8,audioPath:source.audioPath,sha256:source.sha256},()=>{});
  assert.equal(r.environment.systemPromptSha256,sha(JSON.stringify([messages[0]])));assert.equal(r.environment.effectiveRequestSettings.contextShift,false);
  const item={profile:profile.id,protocol,index,mode,input:typeof current.content==='string'?current.content:source.transcript,reply:r.text,messages:clean,
   modelLoadMs:r.modelLoadMs,inferenceMs:r.inferenceMs,environment:r.environment};results.push(item);save();
  console.log(JSON.stringify({profile:profile.id,protocol,index,mode,reply:r.text,inferenceMs:Math.round(r.inferenceMs)}));return r.text;
 }finally{clearTimeout(timer);}
}
(async()=>{console.log('Artifacts: '+directory);save();try{
 const branches=Object.fromEntries(profiles.map(p=>[p.id,[]]));
 for(const [i,source]of sources.prefix.entries())for(const profile of profiles){const current={role:'user',content:inputAudio(source)},history=branches[profile.id];const reply=await ask(profile,'reported-prefix',i,history,current,source,'audio');history.push(current,{role:'assistant',content:reply});}
 for(const [i,source]of sources.guesses.entries())for(const mode of ['audio','text'])for(const profile of profiles)await ask(profile,mode==='audio'?'audio-guess':'asr-guess',i,[],{role:'user',content:mode==='audio'?inputAudio(source):source.transcript},source,mode);
 for(const scenario of scenarios){const histories=Object.fromEntries(profiles.map(p=>[p.id,[...(scenario.history||[])]]));for(const [i,text]of scenario.turns.entries())for(const profile of profiles){const current={role:'user',content:text},history=histories[profile.id];const reply=await ask(profile,'text-game',`${scenario.id}:${i}`,history,current,sources.prefix[0],'text');history.push(current,{role:'assistant',content:reply});}}
 for(const profile of profiles)await ask(profile,'memory-full',0,memoryHistory,memoryCurrent,sources.prefix[0],'text');
 await ask(profiles[0],'memory-truncated-control',0,memoryHistory.slice(-12),memoryCurrent,sources.prefix[0],'text');
 const badHistory=[];for(const s of badSources.slice(0,6))badHistory.push({role:'user',content:inputAudio(s)},{role:'assistant',content:s.reply});
 for(const profile of profiles)await ask(profile,'bad-history',6,badHistory,{role:'user',content:inputAudio(badSources[6])},badSources[6],'audio');
 assert.equal(results.length,96);metadata.completedAt=new Date().toISOString();delete metadata.error;
 }finally{engine.dispose();clearTimeout(deadline);save();}})().catch(error=>{metadata.error=String(error.stack||error);save();console.error(error);process.exitCode=1;});

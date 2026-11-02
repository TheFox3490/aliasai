// Standalone listening samples from existing DeepSeek answers; no API calls, no app DB writes.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto');
const {PythonTtsEngine}=require('../../dist-electron/electron/tts.cjs');
const root=path.resolve(__dirname,'../..'),directory=path.join(root,'audio-examples/qwen3-tts-0.6b-customvoice');
fs.mkdirSync(directory,{recursive:true});
const sourceFile=path.join(root,'docs/research/2026-11-02-deepseek-comparison.json'),source=JSON.parse(fs.readFileSync(sourceFile,'utf8'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const selection=[
 ['01-compass-aiden','clean-game-chat',1,'aiden'],['02-compass-ryan','clean-game-chat',1,'ryan'],['03-compass-serena','clean-game-chat',1,'serena'],
 ['04-thermopaste-aiden','new-mixed-intent',1,'aiden'],['05-virtualization-aiden','regression-virtualization',0,'aiden'],['06-conversation-aiden','regression-casual-chat',0,'aiden'],
];
const textOnly=text=>text.replace(/\p{Extended_Pictographic}\uFE0F?/gu,'').replace(/\*\*/g,'').trim();
const file=path.join(directory,'results.json'),previous=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
const items=selection.map(([id,scenario,index,voice])=>{const found=source.remote.results.find(r=>r.scenario===scenario&&r.index===index);assert(found);return{id,scenario,index,voice,originalText:found.reply,text:textOnly(found.reply),sourceResponseId:found.environment.responseId};});
const metadata={model:'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice',device:'cpu',dtype:'float32',threads:8,seed:42,
 source:'docs/research/2026-11-02-deepseek-comparison.json',sourceSha256:sha(fs.readFileSync(sourceFile)),
 note:'Original final content only. No reasoning. Only emoji/Markdown emphasis removal. No streaming; first playable audio is the complete WAV. Not an ASR quality evaluation.',items};
if(previous)assert.deepEqual(previous.items,items,'Existing samples must keep exact sources');
const results=previous?.results||[],save=()=>fs.writeFileSync(file,JSON.stringify({...metadata,results},null,2));
const engine=new PythonTtsEngine(root,path.join(directory,'.jobs'));
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function index(){
 const lines=['# Примеры Qwen3-TTS 0.6B CustomVoice','','Исходные тексты — сохранённые финальные ответы DeepSeek. Генерация локально, CPU FP32, 8 потоков, seed42. Первые три файла: одна реплика тремя голосами.','',
 '| Файл | Голос | Аудио, с | Синтез, с | RTF |','| --- | --- | ---: | ---: | ---: |'];
 for(const r of results)lines.push(`| [${r.id}.wav](${r.id}.wav) | ${r.voice} | ${r.durationSeconds.toFixed(2)} | ${(r.timing.synthesisMs/1000).toFixed(2)} | ${r.timing.realTimeFactor.toFixed(2)} |`);
 lines.push('','RTF = время синтеза / длительность звука: меньше 1 — быстрее воспроизведения. Загрузка модели/запуск worker считаются отдельно в results.json.','',
 'Режим возвращает весь WAV целиком, поэтому время синтеза не является задержкой первого streaming-фрагмента. Автоматической озвучки в приложении ещё нет.','',
 'У готовых голосов этой модели нет русского носителя: Aiden/Ryan — английские, Serena — китайский. Русский язык выбран явно; оцените произношение и акцент.','');
 fs.writeFileSync(path.join(directory,'README.md'),lines.join('\n')+'\n');
 fs.writeFileSync(path.join(directory,'index.html'),'<!doctype html><html lang="ru"><meta charset="utf-8"><title>Qwen3-TTS 0.6B — примеры</title><style>body{max-width:850px;margin:32px auto;padding:0 20px;font:16px/1.5 system-ui;background:#fafaf8;color:#202524}article{padding:20px;margin:16px 0;background:white;border:1px solid #ddd;border-radius:12px}audio{width:100%}small{color:#555}p{white-space:pre-wrap}</style><h1>Qwen3-TTS 0.6B CustomVoice</h1><p>Финальные ответы DeepSeek · локальный CPU FP32 · первые три записи отличаются только голосом.</p>'+results.map(r=>`<article><h2>${escape(r.id)}</h2><audio controls preload="metadata" src="${r.id}.wav"></audio><p>${escape(r.text)}</p><small>Аудио ${r.durationSeconds.toFixed(2)} с · синтез ${(r.timing.synthesisMs/1000).toFixed(2)} с · RTF ${r.timing.realTimeFactor.toFixed(2)} · ${r.coldModel?'холодная модель':'прогретая модель'}</small></article>`).join('')+'</html>');
}
(async()=>{console.log('Audio examples: '+directory);try{
 for(const item of items){const saved=results.find(r=>r.id===item.id);if(saved){assert.equal(sha(fs.readFileSync(path.join(directory,item.id+'.wav'))),saved.sha256);continue;}
  console.log('START '+item.id);const r=await engine.synthesize({requestId:randomUUID(),text:item.text,voice:item.voice,language:'Russian',threads:8,seed:42},{phase:phase=>console.log(item.id+': '+phase)});
  fs.writeFileSync(path.join(directory,item.id+'.wav'),r.wav,{flag:'wx'});fs.writeFileSync(path.join(directory,item.id+'.txt'),item.text+'\n');
  const {wav,...result}=r;results.push({...item,...result,audioPath:item.id+'.wav'});save();index();
  console.log(JSON.stringify({id:item.id,durationSeconds:r.durationSeconds,timing:r.timing,memory:r.environment.memoryMiB,finishReason:r.environment.finishReason}));
 }
 save();index();console.log('DONE '+results.length+' examples');
 }finally{engine.dispose();}})().catch(error=>{console.error(error);process.exitCode=1;});

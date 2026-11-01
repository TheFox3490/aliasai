const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {root,sha}=require('./research_sources.cjs');
const directory=path.resolve(process.argv[2]),raw=JSON.parse(fs.readFileSync(path.join(directory,'results.json'),'utf8'));
assert(raw.completedAt&&!raw.error);assert.equal(raw.results.length,96);assert.equal(raw.sources.length,4);
const reference=raw.results[0].environment;
const previous=require('../docs/research/2026-11-02-user-prompt.json');
assert.equal(raw.profiles.find(p=>p.id==='user-v1').sha256,previous.profiles.find(p=>p.id==='user-original').sha256);
assert.equal(raw.profiles.find(p=>p.id==='user-v1-1').sha256,previous.profiles.find(p=>p.id==='user-edited').sha256);
const median=a=>{a=[...a].sort((x,y)=>x-y);return(a[(a.length-1)>>1]+a[a.length>>1])/2;};
for(const profile of raw.profiles){assert.equal(sha(profile.text),profile.sha256);assert.equal(raw.results.filter(r=>r.profile===profile.id).length,profile.id==='production-v2'?20:19);}
for(const r of raw.results){
 const p=raw.profiles.find(p=>p.id===r.profile),e=r.environment;assert.equal(r.messages[0].content,p.text);assert.equal(e.systemPromptSha256,sha(JSON.stringify([r.messages[0]])));
 for(const key of ['modelRevision','modelLockSha256','runtimeLockSha256','templateSha256'])assert.equal(e[key],reference[key],key);
 assert.deepEqual(e.effectiveRequestSettings,reference.effectiveRequestSettings);assert.equal(e.effectiveRequestSettings.contextShift,false);assert.equal(e.finishReason,'stop');
 const users=r.messages.filter(m=>m.role==='user'),assistants=r.messages.filter(m=>m.role==='assistant').map(m=>m.content);
 for(const u of users)assert.equal(typeof u.content==='string',r.mode==='text');
 if(r.protocol==='reported-prefix'){
  const previous=raw.results.filter(x=>x.profile===r.profile&&x.protocol===r.protocol&&x.index<r.index).sort((a,b)=>a.index-b.index);
  assert.deepEqual(assistants,previous.map(x=>x.reply));assert.equal(users.length,r.index+1);
 }else if(r.protocol==='audio-guess'||r.protocol==='asr-guess'){
  assert.equal(r.messages.length,2);const s=raw.sources[r.index];
  if(r.mode==='audio')assert.equal(users[0].content[0].input_audio.sha256,s.sha256);else assert.equal(users[0].content,s.transcript);
 }else if(r.protocol==='text-game'){
  const split=r.index.lastIndexOf(':'),id=r.index.slice(0,split),i=Number(r.index.slice(split+1)),scenario=raw.scenarios.find(s=>s.id===id);
  const previous=raw.results.filter(x=>x.profile===r.profile&&x.protocol===r.protocol&&x.index.startsWith(id+':')&&Number(x.index.slice(split+1))<i).sort((a,b)=>Number(a.index.slice(split+1))-Number(b.index.slice(split+1)));
  assert.deepEqual(assistants,[...(scenario.history||[]).filter(m=>m.role==='assistant').map(m=>m.content),...previous.map(x=>x.reply)]);
  assert.deepEqual(users.map(m=>m.content),[...(scenario.history||[]).filter(m=>m.role==='user').map(m=>m.content),...scenario.turns.slice(0,i+1)]);
 }else if(r.protocol==='memory-full'||r.protocol==='memory-truncated-control'){
  const history=r.protocol==='memory-full'?raw.memory.history:raw.memory.history.slice(-12);assert.deepEqual(r.messages.slice(1),[...history,raw.memory.current]);
 }else if(r.protocol==='bad-history'){
  const control=raw.results.find(x=>x.protocol==='bad-history');assert.deepEqual(r.messages.slice(1),control.messages.slice(1));assert.equal(r.messages.length,14);
 }else throw Error('Unknown protocol');
}
const summary={date:raw.date,artifact:path.basename(directory),startedAt:raw.startedAt,completedAt:raw.completedAt,historyPolicy:raw.historyPolicy,
 profiles:raw.profiles,protocols:raw.protocols,scenarios:raw.scenarios,memory:raw.memory,sources:raw.sources,limitations:raw.limitations,
 model:{repository:reference.modelRepository,revision:reference.modelRevision,modelLockSha256:reference.modelLockSha256,runtime:reference.runtimeVersion,runtimeLockSha256:reference.runtimeLockSha256,templateSha256:reference.templateSha256},
 parameters:reference.effectiveRequestSettings,context:65536,backend:'Vulkan0 language + Vulkan0 mmproj',
 counts:{total:raw.results.length,audio:raw.results.filter(r=>r.mode==='audio').length,text:raw.results.filter(r=>r.mode==='text').length},
 descriptive:raw.profiles.map(p=>{const rows=raw.results.filter(r=>r.profile===p.id&&r.protocol!=='memory-truncated-control');return{profile:p.id,requests:rows.length,
  medianInferenceMs:median(rows.map(r=>r.inferenceMs)),medianCompletionTokens:median(rows.map(r=>r.environment.usage.completion_tokens)),
  emojiReplies:rows.filter(r=>/\p{Extended_Pictographic}/u.test(r.reply)).length,markupReplies:rows.filter(r=>/\*\*|^\s*[-#] /m.test(r.reply)).length};}),
 results:raw.results.map(r=>({profile:r.profile,protocol:r.protocol,index:r.index,mode:r.mode,input:r.input,reply:r.reply,
  modelLoadMs:r.modelLoadMs,inferenceMs:r.inferenceMs,contextMessages:r.messages.length,messagesSha256:sha(JSON.stringify(r.messages)),usage:r.environment.usage,serverTimings:r.environment.serverTimings}))};
fs.writeFileSync(path.join(root,'docs/research/2026-11-02-prompt-versions.json'),JSON.stringify(summary,null,2)+'\n');
const keys=[];for(let i=0;i<3;i++)keys.push(['reported-prefix',i,'audio']);for(let i=0;i<4;i++)for(const[protocol,mode]of[['audio-guess','audio'],['asr-guess','text']])keys.push([protocol,i,mode]);
for(const s of raw.scenarios)for(let i=0;i<s.turns.length;i++)keys.push(['text-game',s.id+':'+i,'text']);keys.push(['memory-full',0,'text'],['memory-truncated-control',0,'text'],['bad-history',6,'audio']);
let md='# Все ответы: сравнение версий промпта\n\n2 ноября 2026. Один seed42/проход; все ответы реальные, без редактирования.\nПолная история; только отдельный memory-truncated-control использует6пар.\nПараметры/ограничения и выводы — [основной отчёт](2026-11-02-prompt-versions.md).\n\n';
for(const[protocol,index,mode]of keys){const group=raw.results.filter(r=>r.protocol===protocol&&r.index===index&&r.mode===mode);assert(group.length);md+=`## ${protocol} · ${index} · ${mode}\n\n`;
 if(protocol==='audio-guess'){const s=raw.sources[index];md+=`Ожидаемая карточка для разбора: ${s.expected}. Модели её не сообщали. [Исходный WAV](${path.join(directory,s.id+'.wav').replace(/\\/g,'/')}).\n\n`;}
 md+=(mode==='audio'?'Ориентир — сохранённый ASR, не передаётся аудиоветке: ':'Пользователь: ')+group[0].input+'\n\n';
 for(const r of group)md+=`**${r.profile}**\n\n`+r.reply.split('\n').map(line=>line?'> '+line:'>').join('\n')+'\n\n';
}
fs.writeFileSync(path.join(root,'docs/research/2026-11-02-prompt-versions-replies.md'),md.trimEnd()+'\n');
console.log(JSON.stringify({counts:summary.counts,descriptive:summary.descriptive}));

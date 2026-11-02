// Export visible answers and protocol evidence; do not publish raw reasoning.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {root,sha}=require('./research_sources.cjs');
const directory=path.resolve(process.argv[2]||path.join(root,'artifacts/remote-dialogue-20261102'));
const remote=JSON.parse(fs.readFileSync(path.join(directory,'remote.json'),'utf8'));
const gemma=JSON.parse(fs.readFileSync(path.join(directory,'gemma.json'),'utf8'));
assert(remote.completedAt&&gemma.completedAt,'Both comparisons must complete before export');
const original=require('../docs/research/2026-11-02-live-dialogue-review.json');
const repeats=require('../artifacts/routerai/repeat-docker.json');
const probe=require('../artifacts/remote-real-1793577505637/results.json');
function clean(value){if(Array.isArray(value))return value.map(clean);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).flatMap(([key,v])=>key==='reasoning_content'?[[key+'Sha256',sha(v)],[key+'Characters',v.length]]:['modelFiles','runtimeFiles','effectiveSettings','prompt'].includes(key)?[]:[[key,clean(v)]]));return value;}
const sum=items=>items.reduce((s,r)=>{const u=r.environment.usage||{};s.calls++;s.input+=u.prompt_tokens||0;s.output+=u.completion_tokens||0;s.reasoning+=u.completion_tokens_details?.reasoning_tokens||0;s.reportedCost+=u.cost||0;return s;},{calls:0,input:0,output:0,reasoning:0,reportedCost:0});
const data={date:'2026-11-02',artifact:path.basename(directory),method:'One seed42 pass; same user-v1-1 prompt. DeepSeek text ASR with exact reasoning_content replay; local Gemma text ASR control; original Gemma audio is historical. Fixed recorded user sequences after role reversal are counterfactual, not live games.',
 limitations:'Not an ASR accuracy benchmark or win-rate estimate. One speaker, three saved dialogues; generated histories differ. Seed does not guarantee identical remote responses. Seeded artificial histories explicitly have empty reasoning, never fabricated thoughts.',
 remote:clean(remote),gemma:clean(gemma),repeats:clean(repeats),realProbe:{artifact:'remote-real-1793577505637',restartBeforeTurn:3,results:clean(probe)},
 totals:sum(remote.results),repeatTotals:sum(repeats),probeTotals:sum(probe.map(t=>({environment:t.environment.remote}))),originalReview:'2026-11-02-live-dialogue-review.json'};
const output=path.join(root,'docs/research/2026-11-02-deepseek-comparison');
const exported=JSON.stringify(data,null,2);
for(const r of remote.results.filter(r=>r.reasoning_content.length>30))assert(!exported.includes(JSON.stringify(r.reasoning_content)),'Raw model thinking must stay local');
const key=fs.readFileSync(path.join(root,'remote-api.txt'),'utf8').replace(/^\uFEFF/,'').split(/\r?\n/)[0].trim();assert(!exported.includes(key));
fs.writeFileSync(output+'.json',exported+'\n');
const lines=['# DeepSeek и Gemma: все финальные ответы','',data.method,'','Системный промпт user-v1-1; текст мыслей не публикуется. SHA и usage — в JSON.',''];
const quote=t=>String(t).split(/\r?\n/).map(l=>'> '+l).join('\n');
for(const scenario of remote.scenarios){lines.push('## '+scenario.id,'');if(scenario.limitation)lines.push(scenario.limitation,'');if(scenario.history)lines.push(`Начальная история задана заранее: ${scenario.history.length/2} пар. Для чужих/синтетических assistant мысли не выдумывались.`,'');
 for(const r of remote.results.filter(r=>r.scenario===scenario.id)){
  lines.push(`### Ход ${r.index+1}`,'','Пользователь:','',quote(r.input),'');
  if(scenario.sourceDialogue){const d=original.dialogues.find(d=>d.id===scenario.sourceDialogue);lines.push('Gemma, исходный WAV (исторический ответ):','',quote(d.turns[r.index].reply),'');}
  const control=gemma.results.find(x=>x.scenario===r.scenario&&x.index===r.index);if(control)lines.push('Gemma, тот же текст ASR (новый прогон):','',quote(control.reply),'');
  lines.push('DeepSeek, текст ASR + сохранённый reasoning_content:','',quote(r.reply),'');
 }
}
lines.push('## Повтор объяснения Docker','','После единственного ответа с выдуманной репликой пользователя выполнены три независимых повтора того же запроса с теми же requested settings.','');
for(const r of repeats)lines.push(`Повтор ${r.index+1}:`,'',quote(r.text),'');
fs.writeFileSync(output+'-replies.md',lines.join('\n')+'\n');console.log(JSON.stringify({output,remote:remote.results.length,gemma:gemma.results.length,repeats:repeats.length,bytes:Buffer.byteLength(exported)}));

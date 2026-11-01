const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {root}=require('./research_sources.cjs');
const directory=path.resolve(process.argv[2]),raw=JSON.parse(fs.readFileSync(path.join(directory,'results.json'),'utf8'));
assert(raw.completedAt&&!raw.error);assert.equal(raw.results.length,18);
const base=raw.results.find(r=>r.id==='empty-user').inputTokens;
const samples=raw.results.filter(r=>r.seconds&&r.kind!=='two-turn-history');
for(const row of samples)assert.equal(row.inputTokens-base,Math.ceil(row.seconds*25)+2,'Observed formula must match every single-clip sample');
const overheadWithOk=raw.results.find(r=>r.id==='two-audio-pairs').inputTokens-base-2*(raw.results.find(r=>r.id==='real-0').inputTokens-base);
assert.equal(overheadWithOk,12);assert.equal(raw.overflow.kind,'context');assert.match(raw.overflow.details,/70022/);
const budgets=raw.results.filter(r=>r.id.startsWith('system-')||r.id==='production-system-empty-user').map(r=>{
 const turns=(seconds,replyTokens)=>Math.floor((65536-512-r.inputTokens+replyTokens+10)/(Math.ceil(seconds*25)+2+replyTokens+10));
 return {profile:r.id.replace(/^system-/,''),baseRequestTokens:r.inputTokens,
  assumptions:{replyTokens:40,approximatePairWrapperTokens:10,reserve:512},
  scenarios:[5,10,20].map(seconds=>({seconds,estimatedTurns:turns(seconds,40),estimatedUserAudioMinutes:turns(seconds,40)*seconds/60,
   conservativeTurnsWith512TokenReplies:turns(seconds,512)}))};
});
const env=raw.results[0].environment;
const summary={date:raw.date,artifact:path.basename(directory),startedAt:raw.startedAt,completedAt:raw.completedAt,
 model:{repository:env.modelRepository,revision:env.modelRevision,runtime:env.runtimeVersion,modelLockSha256:env.modelLockSha256,runtimeLockSha256:env.runtimeLockSha256},
 parameters:env.effectiveRequestSettings,context:raw.context,reserve:raw.reserve,baseRequestTokens:base,
 observedAudioFormula:'ceil(durationSeconds * 25) + 2 additional prompt tokens per WAV, relative to same empty-user request',
 caveat:'Observed on this GGUF/b12032, PCM16 mono and tested durations/content; not a universal model rule. Capacity scenarios assume 40-token replies and approximate wrapper overhead; latency/timeout can constrain use earlier.',
 extraPairOverheadIncludingFixedOk:overheadWithOk,budgets,overflow:raw.overflow,
 measurements:raw.results.map(r=>({id:r.id,seconds:r.seconds,sampleRate:r.sampleRate,kind:r.kind,inputTokens:r.inputTokens,outputTokens:r.outputTokens,
  audioIncrement:r.seconds&&r.kind!=='two-turn-history'?r.inputTokens-base:undefined,inferenceMs:r.inferenceMs,reply:r.reply,messages:r.messages}))};
const output=path.join(root,'docs/research/2026-11-02-audio-context.json');fs.writeFileSync(output,JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({output,base,audio:samples.map(r=>({seconds:r.seconds,tokens:r.inputTokens-base})),budgets}));

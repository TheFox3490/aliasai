// Export a compact, reviewable record without WAV payloads or unrelated chat history.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),sha=text=>crypto.createHash('sha256').update(text).digest('hex');
const {dialoguePrompt,dialoguePromptVersion}=require('../dist-electron/shared/dialogue.js');
const directories=process.argv.slice(2);
assert.equal(directories.length,5,'Pass the four comparison artifacts and selected validation artifact');
const rounds=directories.map(directory=>({directory:path.basename(directory),data:JSON.parse(fs.readFileSync(path.join(directory,'results.json'),'utf8'))}));
assert.equal(rounds[0].data.results.length,26);
assert.ok([14,15].includes(rounds[1].data.results.length)); // Archived concise round predates matched-history text control.
assert.deepEqual(rounds.slice(2).map(r=>r.data.results.length),[15,15,5]);
const results=rounds.flatMap(round=>round.data.results.map(item=>{
  const prompt=round.data.prompts.find(p=>p.id===item.prompt);assert.ok(prompt);assert.ok(item.reply.trim());
  assert.equal(item.environment.finishReason,'stop');
  const audio=item.requestMessages.at(-1).content;
  return {round:round.directory,prompt:item.prompt,promptSha256:sha(prompt.text),scenario:item.scenario,index:item.index,input:item.input,reply:item.reply,
    audioSha256:Array.isArray(audio)?audio[0].input_audio.sha256:null,modelLoadMs:item.modelLoadMs,inferenceMs:item.inferenceMs};
}));
const audioHashes=new Set(results.filter(r=>r.audioSha256).map(r=>r.audioSha256));assert.equal(audioHashes.size,1,'The reported WAV must be identical');
const accepted=rounds.at(-2).data.prompts[0];assert.equal(accepted.text,dialoguePrompt);
assert.equal(rounds.at(-1).data.prompts[0].id,dialoguePromptVersion);assert.equal(rounds.at(-1).data.prompts[0].text,dialoguePrompt);
assert.ok(rounds.at(-1).data.results.every(item=>item.environment.promptVersion===dialoguePromptVersion));
const env=rounds[0].data.results[0].environment;
const summary={date:'2026-11-01',kind:'behavioural pilot, not ASR accuracy or robust win-rate measurement',
  model:{repository:env.modelRepository,revision:env.modelRevision,modelLockSha256:env.modelLockSha256,runtime:env.runtimeVersion,runtimeLockSha256:env.runtimeLockSha256},
  parameters:{context:65536,temperature:1,topP:.95,topK:64,minP:.05,seed:42,maxTokens:512,thinking:false,cachePrompt:false,backend:'Vulkan0 requested'},
  selected:{version:dialoguePromptVersion,sha256:sha(dialoguePrompt)},
  rounds:rounds.map(r=>({directory:r.directory,count:r.data.results.length,prompts:r.data.prompts})),
  counts:{total:results.length,text:results.filter(r=>!r.audioSha256).length,audio:results.filter(r=>r.audioSha256).length},results};
const output=path.join(root,'docs/research/2026-11-01-alias-prompt.json');fs.writeFileSync(output,JSON.stringify(summary,null,2)+'\n');
console.info(JSON.stringify({output,counts:summary.counts,selected:summary.selected}));

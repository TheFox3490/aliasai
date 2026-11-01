// Isolated behavioural comparison; labels/expected answers never enter messages.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {LlamaServerEngine}=require('../dist-electron/electron/llama.cjs');
const {dialoguePrompt,dialoguePromptVersion}=require('../dist-electron/shared/dialogue.js');
const dialogueContextTurns=6; // Frozen historical protocol, not the application's current history policy.
const {encodeWav,inspectWav}=require('../dist-electron/shared/wav.js');
const root=path.resolve(__dirname,'..'),sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const directory=path.join(root,'artifacts',`alias-prompt-${Date.now()}`);fs.mkdirSync(directory,{recursive:true});
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'alias-prompt-cases.json'),'utf8'));
const singleVariant=process.argv.includes('--no-examples')?'noExamples':process.argv.includes('--balanced')?'balanced':process.argv.includes('--concise')?'concise':null;
const selected=process.argv.includes('--selected');
const prompts=selected?[{id:dialoguePromptVersion,text:dialoguePrompt}]:singleVariant ? [{id:singleVariant,text:fixture[singleVariant+'Prompt']}] : [{id:'baseline',text:fixture.baselinePrompt},{id:'candidate',text:fixture.candidatePrompt}];
const scenarios=selected?fixture.validationScenarios:fixture.scenarios;
const source=Buffer.from(encodeWav([new Float32Array(8000).fill(.1)],16000));const audioPath=path.join(directory,'transport-only.wav');fs.writeFileSync(audioPath,source);
const results=[],engine=new LlamaServerEngine(root,'gemma4-e4b-no-thinking',undefined,'vulkan');
const save=()=>fs.writeFileSync(path.join(directory,'results.json'),JSON.stringify({createdAt:new Date().toISOString(),prompts,scenarios,results},null,2));
const hardTimeout=setTimeout(()=>{console.error('Whole probe timeout');engine.dispose();process.exitCode=1;},15*60*1000);
async function ask(profile,scenario,index,messages,input={audioPath,bytes:source}) {
  const timer=setTimeout(()=>engine.dispose(),240000);
  try {
    const result=await engine.chat({requestId:crypto.randomUUID(),audioPath:input.audioPath,sha256:sha(input.bytes),threads:8,messages},()=>{});
    if(selected)assert.equal(result.environment.promptVersion,dialoguePromptVersion);
    const item={prompt:profile.id,promptSha256:sha(profile.text),scenario:scenario.id,kind:scenario.kind,index,input:scenario.turns?.[index]??'original captured WAV',reply:result.text,
      modelLoadMs:result.modelLoadMs,inferenceMs:result.inferenceMs,requestMessages:messages,environment:result.environment};
    // Audio payloads stay in local raw artifacts only through WAV copies, not massive JSON.
    item.requestMessages=messages.map(m=>({role:m.role,content:Array.isArray(m.content)?m.content.map(c=>({...c,input_audio:{format:'wav',sha256:sha(Buffer.from(c.input_audio.data,'base64'))}})):m.content}));
    results.push(item);save();console.info(JSON.stringify({prompt:item.prompt,scenario:item.scenario,index,reply:item.reply,inferenceMs:item.inferenceMs}));return result.text;
  } finally {clearTimeout(timer);}
}
(async()=>{
  save();
  try {
    for(const profile of prompts) {
      for(const scenario of scenarios) {
        const history=[];
        for(const [index,text] of scenario.turns.entries()) {
          const messages=[{role:'system',content:profile.text},...history.slice(-dialogueContextTurns*2),{role:'user',content:text}];
          const reply=await ask(profile,scenario,index,messages);history.push({role:'user',content:text},{role:'assistant',content:reply});
        }
      }
    }
    // Read-only replay of the user's reported virtualization turn, when available.
    if(selected)return;
    const db=new DatabaseSync(path.join(process.env.APPDATA,'aliasai','dialogues.sqlite'),{readOnly:true});
    try {
      const row=db.prepare("SELECT dialogue_id,data FROM turns WHERE data LIKE ? ORDER BY rowid DESC LIMIT 1").get('%Ммм, виртуализация%');
      if(row) {
        const turn=JSON.parse(row.data),previous=db.prepare('SELECT data FROM turns WHERE dialogue_id=? ORDER BY rowid').all(row.dialogue_id).map(r=>JSON.parse(r.data));
        const prior=previous.slice(0,previous.findIndex(t=>t.id===turn.id)).filter(t=>t.status==='completed').slice(-dialogueContextTurns);
        const audio=[];
        for(const t of [...prior,turn]) {
          if(!/^[a-zA-Z0-9._-]+$/.test(t.audioId))throw Error('Invalid source ID');
          const bytes=fs.readFileSync(path.join(process.env.APPDATA,'aliasai','dialogue-audio',t.audioId+'.wav'));inspectWav(bytes);
          if(sha(bytes)!==t.environment.sourceSha256)throw Error('Source changed');
          const local=path.join(directory,t.id+'.wav');fs.writeFileSync(local,bytes);audio.push({audioPath:local,bytes});
        }
        for(const profile of prompts) {
          const history=[];for(const [index,t] of prior.entries())history.push({role:'user',content:[{type:'input_audio',input_audio:{data:audio[index].bytes.toString('base64'),format:'wav'}}]},{role:'assistant',content:t.reply});
          await ask(profile,{id:'reported-audio-original-history',kind:'audio'},0,[{role:'system',content:profile.text},...history,{role:'user',content:[{type:'input_audio',input_audio:{data:audio.at(-1).bytes.toString('base64'),format:'wav'}}]}],audio.at(-1));
          if(singleVariant) await ask(profile,{id:'reported-audio-fresh',kind:'audio'},0,[{role:'system',content:profile.text},{role:'user',content:[{type:'input_audio',input_audio:{data:audio.at(-1).bytes.toString('base64'),format:'wav'}}]}],audio.at(-1));
          if(turn.transcript.trim()) await ask(profile,{id:'reported-asr-text-fresh',kind:'guess',turns:[turn.transcript]},0,[{role:'system',content:profile.text},{role:'user',content:turn.transcript}]);
          if(singleVariant && turn.transcript.trim()) {
            const textHistory=[];for(const t of prior)textHistory.push({role:'user',content:t.transcript},{role:'assistant',content:t.reply});
            await ask(profile,{id:'reported-asr-text-original-history',kind:'guess',turns:[turn.transcript]},0,[{role:'system',content:profile.text},...textHistory,{role:'user',content:turn.transcript}]);
          }
        }
      }
    } finally {db.close();}
  } finally {engine.dispose();clearTimeout(hardTimeout);save();console.info(`Artifacts: ${directory}`);}
})().catch(error=>{console.error(error);process.exitCode=1;});

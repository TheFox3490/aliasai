// Isolated text-only experiment. No app DB, audio, TTS or remote API calls.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const {verifyLlamaAssets,gemmaConfiguration,llamaArguments,parseGemmaResponse}=require('../dist-electron/electron/llama.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p),'utf8'));
const fullNormalization = process.argv[2] === '--full';
const twoStage = process.argv[2] === '--two-stage';
const spokenDialogue = process.argv[2] === '--spoken-dialogue';
const quoteControl = spokenDialogue && process.argv[3] === '--rtx-quote-control';
const promptFile = fullNormalization
  ? 'prompts/tts-normalization-gemma-full-v1.txt'
  : spokenDialogue ? 'prompts/user-v1-1.txt' : 'prompts/tts-normalization-gemma-v1.txt';
const prompt=fs.readFileSync(path.join(root,promptFile),'utf8').replace(/\r\n/g,'\n').trim();
const spokenPromptFile = 'prompts/alias-spoken-reply-v1.txt';
const grammarFile = 'prompts/alias-spoken-reply-v1.gbnf';
const spokenPrompt = spokenDialogue ? fs.readFileSync(path.join(root, spokenPromptFile), 'utf8').trim() : null;
const baseGrammar = spokenDialogue ? fs.readFileSync(path.join(root, grammarFile), 'utf8').trim() : null;
const grammar = quoteControl ? baseGrammar.replace('\\u002D]', '\\u002D\\u0022]') : baseGrammar;
if (quoteControl) assert.notEqual(grammar, baseGrammar);
if (spokenDialogue) assert.equal(prompt, require('../dist-electron/shared/dialogue.js').dialoguePrompt);
const stageTwoFile = 'prompts/tts-normalization-cyrillic-v1.txt';
const stageTwoPrompt = twoStage ? fs.readFileSync(path.join(root, stageTwoFile), 'utf8').replace(/\r\n/g, '\n').trim() : null;
const dialogueCases = spokenDialogue ? read('ml/alias-spoken-reply-cases.json').cases : [];
const cases = spokenDialogue ? dialogueCases.filter(c => !quoteControl || c.id === 'rtx')
  : [...read('ml/tts/benchmark-cases.json').cases.filter(c=>c.id!=='short-repeat'),...read('ml/tts/number-probes.json').cases];
assert.equal(cases.length, quoteControl ? 1 : spokenDialogue ? 8 : 6);
const directory=path.join(root,'artifacts','gemma-normalization-'+Date.now());
fs.mkdirSync(directory,{recursive:true});
const profiles = quoteControl ? [{id:'spoken-grammar',temperature:1}] : spokenDialogue
  ? [{id:'baseline',temperature:1},{id:'spoken-prompt',temperature:1},{id:'spoken-grammar',temperature:1}]
  : [{id:'production-temperature-1',temperature:1},{id:'deterministic-temperature-0',temperature:0}];
if (twoStage) profiles.pop();
const report={date:'2026-11-04',startedAt:new Date().toISOString(),promptFile,prompt,promptSha256:hash(prompt),
  inputs:cases.map(c=>({id:c.id,text:c.text,textUtf8Sha256:hash(c.text)})),profiles,results:[],
  protocol:'Six frozen raw TTS texts, independent system+user messages, no history, no examples/expected answers, no audio input/output. Two explicit temperatures, seed42, no thinking. One request per case/profile; not an estimate of population reliability.'};
const save=()=>fs.writeFileSync(path.join(directory,'results.json'),JSON.stringify(report,null,2)+'\n');
if (twoStage) {
  report.stageTwoPromptFile = stageTwoFile;
  report.stageTwoPromptSha256 = hash(stageTwoPrompt);
  report.protocol = 'Two successive text requests per case at temperature 1. Stage 2 receives the exact parsed stage 1 output without history. Both stages run on every case.';
}
if (spokenDialogue) {
  report.inputs = cases;
  report.spokenPromptFile = spokenPromptFile;
  report.spokenPrompt = spokenPrompt;
  report.grammarFile = grammarFile;
  report.grammar = grammar;
  report.protocol = quoteControl ? 'Repeat the RTX grammar case at temperature 1, allowing ASCII double quotes.'
    : 'Eight fixed dialogue inputs, three profiles at temperature 1. Fixed history if present. Same spoken prompt for both experimental profiles.';
}
const latestFile = quoteControl ? 'gemma-spoken-quote-control-latest.txt'
  : spokenDialogue ? 'gemma-spoken-dialogue-latest.txt' : twoStage ? 'gemma-normalization-two-stage-latest.txt'
  : fullNormalization ? 'gemma-normalization-full-latest.txt' : 'gemma-normalization-latest.txt';
fs.writeFileSync(path.join(root,'artifacts',latestFile),directory);
save();
let child,log,key,base,processError='';
async function request(endpoint,body,timeout=240000){
  const r=await fetch(base+endpoint,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(timeout)});
  const text=await r.text();
  if(!r.ok)throw new Error(`Local llama.cpp HTTP ${r.status}: ${text.slice(0,1000)}`);
  return JSON.parse(text);
}
async function freePort(){const s=net.createServer();await new Promise((ok,no)=>s.listen(0,'127.0.0.1',ok).once('error',no));const p=s.address().port;await new Promise(ok=>s.close(ok));return p;}
const watchdog=setTimeout(()=>{child?.kill();process.exitCode=1;},20*60*1000);
async function main(){
  const controller=new AbortController();
  const assets=await verifyLlamaAssets(root,controller.signal,'vulkan');
  const config=gemmaConfiguration(root,'gemma4-e4b-no-thinking',8,240000);
  const port=await freePort();key=crypto.randomUUID();base=`http://127.0.0.1:${port}`;
  const args=llamaArguments(root,config,port,key);
  args[args.indexOf('-ngl')+1]='all';args.splice(args.indexOf('--no-mmproj-offload'),1);
  args.push('--device','Vulkan0','--mmproj-device','Vulkan0');
  const safeArgs=[...args];safeArgs[safeArgs.indexOf('--api-key')+1]='<temporary-local-key>';
  report.model={repository:assets.model.repository,revision:assets.model.revision,files:assets.model.files,
    quantization:'UD-Q4_K_XL',modelLockSha256:hash(fs.readFileSync(path.join(root,'ml/gemma-model-lock.json')))};
  report.runtime={version:assets.runtime.version,lockSha256:hash(fs.readFileSync(path.join(root,'ml/llama-vulkan-runtime-lock.json'))),
    executable:path.join(assets.runtime.directory,assets.runtime.server),arguments:safeArgs};
  report.settings={contextSize:65536,threads:8,backend:'Vulkan0',enableThinking:false,topP:.95,topK:64,minP:.05,seed:42,maxTokens:spokenDialogue ? 512 : 1024,cachePrompt:false,reasoningFormat:'deepseek'};
  log=fs.createWriteStream(path.join(directory,'llama-server.log'),{flags:'wx'});
  const start=performance.now();
  child=spawn(path.join(root,assets.runtime.directory,assets.runtime.server),args,{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,HF_HUB_OFFLINE:'1'}});
  child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
  child.once('error',e=>processError=e.message);child.once('exit',code=>processError=`Owned llama-server exited: ${code}`);
  let ready=false;
  for(let i=0;i<900;i++){
    if(processError)throw new Error(processError);
    try{await request('/health',undefined,1000);ready=true;break;}catch{}
    await new Promise(ok=>setTimeout(ok,200));
  }
  assert(ready,'Server readiness timeout');
  report.serverLoadMs=performance.now()-start;
  const props=await request('/props');
  report.serverProperties=props;
  assert.equal(props.default_generation_settings.n_ctx,65536);
  const params=props.default_generation_settings.params;
  assert.equal(params.temperature,1);assert.equal(params.top_k,64);assert(Math.abs(params.top_p-.95)<1e-6);
  const template=await request('/apply-template',{messages:[{role:'system',content:prompt},{role:'user',content:'Тест'}]});
  assert(!template.prompt.includes('<|think|>'),'Thinking unexpectedly enabled');
  report.templateSha256=hash(template.prompt);save();
  console.log('Artifacts: '+directory);
  for (const c of cases) for (const p of profiles) {
    let input = c.text;
    const dialoguePrompt = spokenDialogue && p.id !== 'baseline' ? `${prompt}\n\n${spokenPrompt}` : prompt;
    const prompts = twoStage ? [prompt, stageTwoPrompt] : [dialoguePrompt];
    for (const [index, systemPrompt] of prompts.entries()) {
      const body={messages:[{role:'system',content:systemPrompt},...(spokenDialogue ? (c.history ?? []) : []),{role:'user',content:input}],temperature:p.temperature,
        top_p:.95,top_k:64,min_p:.05,seed:42,max_tokens:report.settings.maxTokens,cache_prompt:false,stream:false,reasoning_format:'deepseek',
        ...(p.id === 'spoken-grammar' ? { grammar } : {})};
      console.log('START '+p.id+'/'+c.id);
      const started=performance.now(),response=await request('/v1/chat/completions',body),elapsed=performance.now()-started;
      const parsed=parseGemmaResponse(response,65536);
      assert(!response.timings?.cache_n && !response.usage?.prompt_tokens_details?.cached_tokens,'Prompt cache unexpectedly reused');
      const output=parsed.text;
      report.results.push({caseId:c.id,profile:p.id,input,output,inferenceMs:elapsed,request:body,response,
        ...(twoStage ? { stage: index + 1 } : {}),
        automaticChecks:{digitsRemain:/\d/.test(output),latinRemains:/\p{Script=Latin}/u.test(output),unchanged:output===input,nonempty:!!output,
          latinTokensPreserved:JSON.stringify(output.match(/[A-Za-z]+(?:-[A-Za-z]+)*/g)||[])===JSON.stringify(input.match(/[A-Za-z]+(?:-[A-Za-z]+)*/g)||[])}});
      save();
      console.log(JSON.stringify({caseId:c.id,profile:p.id,stage:index + 1,output,inferenceMs:Math.round(elapsed)}));
      input = output;
    }
  }
  report.finishedAt=new Date().toISOString();report.finished=true;save();
}
main().catch(e=>{report.error=e.stack;save();console.error(e);process.exitCode=1;}).finally(async()=>{
  clearTimeout(watchdog);
  if(child&&child.exitCode===null){child.kill();await Promise.race([new Promise(ok=>child.once('exit',ok)),new Promise(ok=>setTimeout(ok,3000))]);}
  log?.end();
});

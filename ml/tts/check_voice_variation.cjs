// Offline matched-text diagnostic; no app integration and no API calls.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {PythonTtsEngine}=require('../../dist-electron/electron/tts.cjs');
const root=path.resolve(__dirname,'../..');
const folder=path.join(root,'audio-examples/qwen3-tts-voice-check');
const seed=43;
const text='Это компас? Он помогает определить стороны света.';
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const originalPath=path.join(root,'audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/03-aiden.json');
const original=JSON.parse(fs.readFileSync(originalPath,'utf8'));
const command=[...original.command];
const nativeWav=path.join(folder,`native-short-aiden-seed${seed}.wav`);
const pythonWav=path.join(folder,`python-short-aiden-seed${seed}.wav`);
const logPath=path.join(folder,`native-short-aiden-seed${seed}.log`);
const resultPath=path.join(folder,`variation-seed${seed}.json`);
for(const file of [nativeWav,pythonWav,logPath,resultPath]){
  if(fs.existsSync(file))throw new Error(`Refusing to overwrite ${file}`);
}
if(sha(command[0])!==original.build.binarySha256)throw new Error('Native binary changed');
const gguf=JSON.parse(fs.readFileSync(path.join(root,'docs/research/2026-11-02-qwen-tts-gguf.json'),'utf8'));
for(const item of gguf.artifacts){if(sha(path.join(root,item.path))!==item.sha256)throw new Error('GGUF changed');}
command[command.indexOf('--seed')+1]=String(seed);
command[command.indexOf('--output')+1]=nativeWav;
fs.mkdirSync(folder,{recursive:true});
const engine=new PythonTtsEngine(root,path.join(root,'artifacts/tts-voice-variation'));
(async()=>{
  let python;
  try{
    python=await engine.synthesize({requestId:`voice-aiden-seed${seed}`,text,voice:'aiden',language:'Russian',threads:8,seed},
      {phase:phase=>console.error(`python: ${phase}`)});
    fs.writeFileSync(pythonWav,python.wav,{flag:'wx'});
  }finally{engine.dispose();}
  console.error('native: synthesizing');
  const log=fs.openSync(logPath,'wx');
  const started=performance.now();
  let child;
  try{child=spawnSync(command[0],command.slice(1),{cwd:root,stdio:['ignore',log,log],timeout:600000,windowsHide:true});}
  finally{fs.closeSync(log);}
  const wallSeconds=(performance.now()-started)/1000;
  const logs=fs.readFileSync(logPath,'utf8');
  const valid=child.status===0 && fs.existsSync(nativeWav) &&
    logs.includes("built-in Qwen voice 'aiden', token 154797") &&
    logs.includes('Qwen codec EOS reached: token 154086');
  const {wav,...pythonMetadata}=python;
  const report={text,seed,voice:'aiden',python:{path:path.relative(root,pythonWav),...pythonMetadata},
    native:{command,exitCode:child.status,error:child.error?.message,valid,wallSeconds,
      path:path.relative(root,nativeWav),sha256:fs.existsSync(nativeWav)?sha(nativeWav):null,logSha256:sha(logPath)},
    caveat:'Same text/voice/requested seed. RNG and native predictor temperature differ; this is a variation check, not equivalent sampling or a speed benchmark.'};
  fs.writeFileSync(resultPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({resultPath,nativeValid:valid,pythonSha256:python.sha256,nativeSha256:report.native.sha256}));
  if(!valid)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1;});

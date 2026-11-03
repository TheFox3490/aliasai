// Sequential resident-worker measurement, matching benchmark-cases.json exactly.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {PythonTtsEngine}=require('../../dist-electron/electron/tts.cjs');
const root=path.resolve(__dirname,'../..');
const args=process.argv.slice(2),options={};
for(let index=0;index<args.length;index+=2){
 if(!['--cases-file','--output-dir'].includes(args[index]) || !args[index+1] || options[args[index]])throw new Error('Expected unique --cases-file / --output-dir arguments');
 options[args[index]]=args[index+1];
}
const folder=path.resolve(root,options['--output-dir']||'audio-examples/qwen3-tts-benchmark-20261102');
const file=path.resolve(root,options['--cases-file']||'ml/tts/benchmark-cases.json');
const inside=(base,target)=>{const relative=path.relative(base,target);return relative!==''&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
if(!inside(path.join(root,'audio-examples'),folder)||!inside(root,file))throw new Error('Experiment paths must stay inside the workspace');
const config=JSON.parse(fs.readFileSync(file,'utf8'));
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
fs.mkdirSync(folder,{recursive:true});
const engine=new PythonTtsEngine(root,folder,{timeoutMs:600000});
(async()=>{
 try{
  for(const item of config.cases){
   const id='python-'+item.id;
   const output=path.join(folder,id+'.json');
   if(fs.existsSync(output)){
    const previous=JSON.parse(fs.readFileSync(output,'utf8'));
    if(previous.textUtf8Sha256!==sha(Buffer.from(item.text)) || previous.configSha256!==sha(fs.readFileSync(file)) || previous.wav.sha256!==sha(fs.readFileSync(path.join(root,previous.wav.path))))throw new Error('Saved sample changed');
    console.log('RESUME '+id);continue;
   }
   if(fs.existsSync(path.join(folder,id+'.wav')))throw new Error('Orphan WAV exists: '+id);
   if(item.text!==item.text.trim() || item.text.includes('\r'))throw new Error('Unexpected outer whitespace/CR');
   console.log('START '+id);
   const started=performance.now();
   const result=await engine.synthesize({requestId:id,text:item.text,voice:config.voice,language:config.language,threads:config.threads,seed:config.seed},
    {phase:phase=>console.log(`${id}: ${phase}`)});
   const wallSeconds=(performance.now()-started)/1000;
   if(result.environment.finishReason!=='eos')throw new Error('Missing Python codec EOS');
   const {wav,...metadata}=result;
   const report={id,engine:'python',case:item,textUtf8Sha256:sha(Buffer.from(item.text)),seed:config.seed,voice:config.voice,
     wallSeconds,...metadata,wav:{path:path.relative(root,path.join(folder,id+'.wav')),sha256:result.sha256,durationSeconds:result.durationSeconds},
     valid:true,scriptSha256:sha(fs.readFileSync(__filename)),configPath:path.relative(root,file),configSha256:sha(fs.readFileSync(file)),
     timingCaveat:'Resident worker; first request includes imports/hash/model load, later requests reuse loaded model. No streaming TTFA measurement. Generation/decode RTF is comparable to native synthesis; native CLI has no resident reuse in this experiment.'};
   fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
   fs.writeFileSync(path.join(folder,id+'.txt'),item.text,{flag:'wx'});
   console.log(JSON.stringify({id,wallSeconds,synthesisSeconds:result.timing.synthesisMs/1000,realTimeFactor:result.timing.realTimeFactor,durationSeconds:result.durationSeconds,coldModel:result.coldModel}));
  }
 }finally{engine.dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});

// Lightweight protocol fixture, not a speech model.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),{createInterface}=require('node:readline');
const {encodeWav}=require('../../dist-electron/shared/wav.js');
const directory=process.argv[2];let loaded=false;
const emit=x=>process.stdout.write(JSON.stringify(x)+'\n');emit({type:'ready',protocolVersion:1});
createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line);if(r.text==='hang')return;
 if(r.text==='worker-error'){emit({type:'error',requestId:r.requestId,error:'Fixture error'});return;}
 const wav=Buffer.from(encodeWav([new Float32Array(1600).fill(.1)],16000)),audioPath=path.join(directory,r.requestId+'.wav');fs.writeFileSync(audioPath,wav);
 emit({type:'phase',requestId:r.requestId,phase:'synthesizing'});
 emit({type:'result',requestId:r.requestId,audioPath:r.text==='bad-path'?path.join(directory,'..','outside.wav'):audioPath,
  sha256:r.text==='bad-hash'?'a'.repeat(64):createHash('sha256').update(wav).digest('hex'),sampleRate:16000,durationSeconds:.1,coldModel:!loaded,
  modelLoadMs:loaded?0:3,synthesisMs:10,saveMs:1,realTimeFactor:.1,environment:{fixture:true,finishReason:'eos'}});loaded=true;
});

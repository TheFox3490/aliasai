const {spawn}=require('node:child_process');
const {mkdirSync,writeFileSync}=require('node:fs');
const path=require('node:path');
const {encodeWav}=require('../dist-electron/shared/wav.js');
const profile=path.resolve(__dirname,`../artifacts/dialogue-ui-${Date.now()}`);
mkdirSync(profile,{recursive:true});
writeFileSync(path.join(profile,'input.wav'),new Uint8Array(encodeWav([Float32Array.from({length:48000},(_,i)=>.2*Math.sin(2*Math.PI*440*i/48000))],48000)));
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
function run(stage){return new Promise((resolve,reject)=>{const child=spawn(require('electron'),[path.join(__dirname,'../tests/electron-dialogue-smoke.cjs'),profile,stage],{env,stdio:'inherit',windowsHide:true});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(`Dialogue UI ${stage}: ${code}`)));});}
(async()=>{
  if(process.argv.includes('--remote-only')){
    const {DialogueStore}=require('../dist-electron/electron/dialogue-store.cjs');
    const {defaultDialogueConfig}=require('../dist-electron/shared/dialogue.js');
    const store=await DialogueStore.open(profile),seed=store.create(defaultDialogueConfig);store.close();
    writeFileSync(path.join(profile,'state.json'),JSON.stringify({asrId:seed.id,audioId:seed.id}));
  }else{await run('edit');await run('restart');}
  await run('remote');await run('remote-restart');console.info(`Artifacts: ${profile}`);
})().catch(error=>{console.error(error);process.exitCode=1;});

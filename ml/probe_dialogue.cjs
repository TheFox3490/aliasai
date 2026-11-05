// Real multi-turn smoke in an isolated profile. No reference-catalog writes.
const {spawnSync}=require('node:child_process');
const {mkdirSync,readFileSync,writeFileSync}=require('node:fs');
const path=require('node:path'),assert=require('node:assert/strict');
const {DialogueStore}=require('../dist-electron/electron/dialogue-store.cjs');
const {ConversationController}=require('../dist-electron/electron/dialogue.cjs');
const {HttpChatEngine}=require('../dist-electron/electron/remote-chat.cjs');
const {httpAsr}=require('../dist-electron/electron/speech-http.cjs');
const {gemmaProfile,speechProfiles}=require('../dist-electron/shared/model-profiles.js');
const {encodeWav}=require('../dist-electron/shared/wav.js');
const root=path.resolve(__dirname,'..');
const directory=path.join(root,'artifacts',`dialogue-real-${Date.now()}`);mkdirSync(directory,{recursive:true});
function canonical(file) {
  const source=readFileSync(file);let format,data;
  assert.equal(source.toString('ascii',0,4),'RIFF');
  for(let offset=12;offset+8<=source.length;) {
    const name=source.toString('ascii',offset,offset+4),size=source.readUInt32LE(offset+4),chunk=source.subarray(offset+8,offset+8+size);
    if(name==='fmt ')format=chunk;if(name==='data')data=chunk;offset+=8+size+(size%2);
  }
  assert.equal(format.readUInt16LE(0),1);assert.equal(format.readUInt16LE(2),1);assert.equal(format.readUInt16LE(14),16);
  const samples=Float32Array.from({length:data.length/2},(_,i)=>data.readInt16LE(i*2)/32768);
  return new Uint8Array(encodeWav([samples],format.readUInt32LE(4)));
}
(async()=>{
  // Windows PowerShell 5 interprets a BOM-less UTF-8 script as the ANSI codepage.
  const synthFile=path.join(directory,'make-fixture.ps1');writeFileSync(synthFile,'\ufeff'+readFileSync(path.join(__dirname,'make_dialogue_fixture.ps1'),'utf8'));
  const synth=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',synthFile,'-OutputDirectory',directory],{windowsHide:true,encoding:'utf8'});
  if(synth.status!==0)throw Error(synth.stdout+synth.stderr);
  const wavs=[0,1,2].map(i=>canonical(path.join(directory,`speech-${i}.wav`)));
  wavs.forEach((wav,i)=>writeFileSync(path.join(directory,`input-${i}.wav`),wav));
  const asrProfile=speechProfiles.find(p=>p.id==='gigaam-v3-ctc');
  const credentials=async profile=>({endpoint:profile.endpoint,key:''});
  const store=await DialogueStore.open(directory),controller=new ConversationController(store,root,{
    asr:()=>httpAsr({credentials},asrProfile),
    chat:()=>new HttpChatEngine(gemmaProfile,()=>credentials(gemmaProfile)),
  });
  const results=[];
  try {
    for(const mode of ['audio','asr']) {
      const dialogue=store.create({mode,asr:asrProfile.id,profileId:gemmaProfile.id,profile:gemmaProfile});
      for(const [index,wav] of wavs.entries()) {
        const metadata={schemaVersion:1,startedAt:new Date().toISOString(),stopReason:'released',limitSeconds:20,microphoneLabel:'Synthetic test input: Microsoft Irina Desktop',requested:{deviceId:'fixture',noiseSuppression:false,autoGainControl:false,echoCancellation:false},trackSettings:{sampleRate:16000},audioContextSampleRate:16000};
        await controller.send({dialogueId:dialogue.id,wav,metadata});
        const turn=store.get(dialogue.id).turns.at(-1);
        console.info(JSON.stringify({mode,index,status:turn.status,transcript:turn.transcript,reply:turn.reply,error:turn.error,timing:turn.timing}));
        results.push({mode,index,...turn});writeFileSync(path.join(directory,'results.json'),JSON.stringify(results,null,2));
        assert.equal(turn.status,'completed',turn.error);
      }
      const final=store.get(dialogue.id).turns.at(-1);
      assert.match(final.reply,/Анн/iu);assert.match(final.reply,/зел[её]н/iu);
      assert.equal(final.environment.contextTurnIds.length,2);
      await controller.cancel();
    }
  } finally {await controller.dispose();store.close();console.info(`Artifacts: ${directory}`);}
})().catch(error=>{console.error(error);process.exitCode=1;});

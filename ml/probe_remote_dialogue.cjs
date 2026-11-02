// Real WAV -> GigaAM -> controller -> RouterAI -> SQLite, including reopen.
// Does not change the user's dialogue/catalog databases.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {DialogueStore}=require('../dist-electron/electron/dialogue-store.cjs');
const {ConversationController}=require('../dist-electron/electron/dialogue.cjs');
const {deepseekModelId}=require('../dist-electron/shared/dialogue.js');
const {inspectWav}=require('../dist-electron/shared/wav.js');
const {root,sha}=require('./research_sources.cjs');
const directory=path.join(root,'artifacts',`remote-real-${Date.now()}`);fs.mkdirSync(directory,{recursive:true});
const source=require('../artifacts/dialogue-modalities-1793560903530/source.json').turns.slice(0,3);
(async()=>{let store=await DialogueStore.open(directory),controller=new ConversationController(store,root);
 const dialogue=store.create({model:deepseekModelId,mode:'asr',asr:'gigaam-v3-ctc',backend:'vulkan',threads:8});
 const results=[];try{for(const [index,t]of source.entries()){
  if(index===2){await controller.dispose();store.close();store=await DialogueStore.open(directory);controller=new ConversationController(store,root);assert.equal(sha(store.get(dialogue.id).turns[0].reasoning_content),results[0].environment.remote.reasoningSha256);}
  const wav=new Uint8Array(fs.readFileSync(path.join(root,'artifacts/dialogue-modalities-1793560903530',t.id+'.wav')));assert.equal(sha(wav),t.environment.sourceSha256);const info=inspectWav(wav);
  const metadata={schemaVersion:1,startedAt:new Date().toISOString(),stopReason:'released',limitSeconds:20,microphoneLabel:'Frozen user recording; isolated replay',requested:{deviceId:'fixture',noiseSuppression:false,autoGainControl:false,echoCancellation:false},trackSettings:{sampleRate:info.sampleRate},audioContextSampleRate:info.sampleRate};
  await controller.send({dialogueId:dialogue.id,wav,metadata});const turn=store.get(dialogue.id).turns.at(-1);assert.equal(turn.status,'completed',JSON.stringify({error:turn.error,failure:turn.failure}));
  assert.equal(turn.environment.remote.reasoningInputMessages,index);assert.equal(turn.environment.remote.reasoningSha256,sha(turn.reasoning_content));
  assert.deepEqual(turn.environment.remote.reasoningInputHashes,results.map(r=>sha(r.reasoning_content)));assert.equal(turn.tts,'disabled');
  results.push(turn);fs.writeFileSync(path.join(directory,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({index,restarted:index===2,transcript:turn.transcript,reply:turn.reply,reasoningInputMessages:index}));
 }console.log('PASS: real GigaAM/RouterAI controller, exact preserved thinking through SQLite restart. Artifacts: '+directory);
 }finally{await controller.dispose();store.close();}})().catch(error=>{console.error(error);process.exitCode=1;});

const {spawn}=require('node:child_process');
const {mkdirSync,writeFileSync,readFileSync}=require('node:fs');
const path=require('node:path'),assert=require('node:assert/strict');
const {RecordingCatalog}=require('../dist-electron/electron/catalog.cjs');
const {encodeWav}=require('../dist-electron/shared/wav.js');
const profile=path.resolve(__dirname,`../artifacts/session-smoke-${Date.now()}`);
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
function run(stage){return new Promise((resolve,reject)=>{const child=spawn(require('electron'),[path.join(__dirname,'../tests/electron-session-smoke.cjs'),profile,stage],{env,stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(`Session smoke ${stage}: exit ${code}`)));});}
(async()=>{
  mkdirSync(profile,{recursive:true});const catalog=await RecordingCatalog.open(profile);
  const session=catalog.createSession({name:'Никита • дом',speaker:'Никита',conditions:'Тишина'});
  const other=catalog.createSession({name:'Другая сессия',speaker:'Другой',conditions:'Другие условия'});
  const wav=new Uint8Array(encodeWav([Float32Array.from({length:48000},(_,i)=>.2*Math.sin(2*Math.PI*440*i/48000))],48000));
  writeFileSync(path.join(profile,'input.wav'),wav);
  const sources=[];
  for(const [index,word] of ['Снегирь','Мост','Лес','Река'].entries()){
    const metadata={schemaVersion:1,startedAt:`2026-10-30T12:0${3-index}:00Z`,stopReason:'released',limitSeconds:20,microphoneLabel:'Тестовый микрофон',requested:{deviceId:'default',noiseSuppression:false,autoGainControl:false,echoCancellation:false},trackSettings:{sampleRate:48000},audioContextSampleRate:48000};
    const saved=await catalog.save({wav,metadata,context:{word,sessionId:index===3?other.id:session.id}});sources.push(saved);
    if(index===1)catalog.update({id:saved.id,expectedRevision:0,word,conditions:'Индивидуальные условия',referenceText:'',referenceStatus:'draft'});
    if(index===0)catalog.update({id:saved.id,expectedRevision:0,word,conditions:session.conditions,referenceText:'Проверенный эталон',referenceStatus:'verified'});
    if(index===2)catalog.trash(saved.id,true);
  }
  const unassigned=await catalog.save({wav,metadata:{schemaVersion:1,startedAt:'2026-10-30T10:00:00Z',stopReason:'released',limitSeconds:20,microphoneLabel:'Без сессии',requested:{deviceId:'default',noiseSuppression:false,autoGainControl:false,echoCancellation:false},trackSettings:{sampleRate:48000},audioContextSampleRate:48000},context:{word:'Без привязки',sessionId:null}});sources.push(unassigned);
  const original=sources.map(source=>({wavPath:source.wavPath,metadataPath:source.metadataPath,wav:readFileSync(source.wavPath),manifest:readFileSync(source.metadataPath)}));
  writeFileSync(path.join(profile,'fixture.json'),JSON.stringify({session,other,sources,unassignedId:unassigned.id}));catalog.close();
  await run('edit');await run('restart');
  for(const source of original){assert.deepEqual(readFileSync(source.wavPath),source.wav);assert.deepEqual(readFileSync(source.metadataPath),source.manifest);}
  console.info(`PASS: original WAV/JSON unchanged. Session edit artifacts: ${profile}`);
})().catch(error=>{console.error(error);process.exitCode=1;});

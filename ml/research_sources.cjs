// Frozen sources for prompt/context experiments. Never writes to user databases.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..'),sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function captureSources(directory,indices=[19,9]) {
 const snapshot=JSON.parse(fs.readFileSync(path.join(root,'artifacts/dialogue-modalities-1793560903530/source.json'),'utf8'));
 const prefix=snapshot.turns.slice(0,3).map(t=>{
  const bytes=fs.readFileSync(path.join(root,'artifacts/dialogue-modalities-1793560903530',t.id+'.wav'));assert.equal(sha(bytes),t.environment.sourceSha256);
  const audioPath=path.join(directory,t.id+'.wav');fs.writeFileSync(audioPath,bytes);
  return {id:t.id,bytes,audioPath,sha256:sha(bytes),transcript:t.transcript,durationSeconds:t.durationSeconds};
 });
 const report=JSON.parse(fs.readFileSync(path.join(root,'docs/research/2026-11-01-gemma-vulkan-audio.json'),'utf8'));
 const db=new DatabaseSync(path.join(process.env.APPDATA,'aliasai','catalog.sqlite'),{readOnly:true});
 const guesses=[];
 try {for(const index of indices) {
  const frozen=report.sources.find(s=>s.index===index),row=db.prepare('SELECT wav_filename,sha256,session_id FROM recordings WHERE id=?').get(frozen.sourceId);
  assert(row);assert.equal(row.sha256,frozen.sourceSha256);
  const bytes=fs.readFileSync(path.join(process.env.APPDATA,'aliasai','recordings',row.wav_filename));assert.equal(sha(bytes),row.sha256);
  const runs=db.prepare("SELECT config_json,result_text,source_sha256 FROM asr_runs WHERE recording_id=? AND status='succeeded' ORDER BY rowid DESC").all(frozen.sourceId);
  const asr=runs.find(r=>JSON.parse(r.config_json).model==='gigaam-v3-ctc'&&r.source_sha256===row.sha256);assert(asr,'Stored GigaAM result required');
  const session=db.prepare('SELECT name,conditions FROM recording_sessions WHERE id=?').get(row.session_id);
  const audioPath=path.join(directory,frozen.sourceId+'.wav');fs.writeFileSync(audioPath,bytes);
  guesses.push({id:frozen.sourceId,bytes,audioPath,sha256:sha(bytes),durationSeconds:frozen.durationSeconds,
   transcript:asr.result_text,expected:frozen.word,session,asrConfig:JSON.parse(asr.config_json)});
 }} finally {db.close();}
 return {prefix,guesses};
}
function inputAudio(source){return [{type:'input_audio',input_audio:{data:source.bytes.toString('base64'),format:'wav'}}];}
function sanitized(messages){return messages.map(m=>({...m,content:typeof m.content==='string'?m.content:m.content.map(c=>({type:c.type,input_audio:{format:'wav',sha256:sha(Buffer.from(c.input_audio.data,'base64'))}}))}));}
module.exports={captureSources,inputAudio,sanitized,sha,root};

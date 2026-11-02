// Local CLI for the future Synthesis tab: UTF-8 text file in, WAV out.
const fs=require('node:fs'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const {PythonTtsEngine}=require('../../dist-electron/electron/tts.cjs');
const [textFile,outputFile,voice='aiden']=process.argv.slice(2);
if(!textFile||!outputFile){console.error('Usage: node ml/tts/synthesize.cjs text.txt output.wav [aiden|ryan|serena|...]');process.exit(2);}
for(const file of [outputFile,outputFile+'.json']){if(fs.existsSync(file))throw new Error(`Refusing to overwrite ${file}`);}
const source=fs.readFileSync(textFile),rawText=source.toString('utf8');
// A TXT file terminator is not an intended prosody hint. Keep internal newlines.
const text=rawText.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
const input={sourcePath:path.resolve(textFile),sourceSha256:createHash('sha256').update(source).digest('hex'),
 rawText,effectiveText:text,effectiveTextSha256:createHash('sha256').update(text,'utf8').digest('hex'),
 normalization:'Remove UTF-8 BOM; normalize CRLF/CR to LF; trim outer whitespace. Internal newlines preserved.'};
const engine=new PythonTtsEngine(path.resolve(__dirname,'../..'),path.resolve('artifacts/tts-cli'));
const controller=new AbortController();process.once('SIGINT',()=>controller.abort(new Error('Остановлено пользователем.')));
(async()=>{try{const result=await engine.synthesize({requestId:randomUUID(),text,voice,language:'Russian',threads:8,seed:42},{signal:controller.signal,phase:p=>console.error(p)});
 fs.writeFileSync(outputFile,result.wav,{flag:'wx'});const {wav,...metadata}=result;fs.writeFileSync(outputFile+'.json',JSON.stringify({input,...metadata},null,2),{flag:'wx'});console.log(JSON.stringify({outputFile,timing:result.timing,durationSeconds:result.durationSeconds}));
 }finally{engine.dispose();}})().catch(error=>{console.error(error);process.exitCode=1;});

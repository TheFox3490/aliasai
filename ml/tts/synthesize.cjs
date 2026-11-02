// Local CLI for the future Synthesis tab: UTF-8 text file in, WAV out.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {PythonTtsEngine}=require('../../dist-electron/electron/tts.cjs');
const [textFile,outputFile,voice='aiden']=process.argv.slice(2);
if(!textFile||!outputFile){console.error('Usage: node ml/tts/synthesize.cjs text.txt output.wav [aiden|ryan|serena|...]');process.exit(2);}
const engine=new PythonTtsEngine(path.resolve(__dirname,'../..'),path.resolve('artifacts/tts-cli'));
const controller=new AbortController();process.once('SIGINT',()=>controller.abort(new Error('Остановлено пользователем.')));
(async()=>{try{const result=await engine.synthesize({requestId:randomUUID(),text:fs.readFileSync(textFile,'utf8').replace(/^\uFEFF/,''),voice,language:'Russian',threads:8,seed:42},{signal:controller.signal,phase:p=>console.error(p)});
 fs.writeFileSync(outputFile,result.wav,{flag:'wx'});const {wav,...metadata}=result;fs.writeFileSync(outputFile+'.json',JSON.stringify(metadata,null,2));console.log(JSON.stringify({outputFile,timing:result.timing,durationSeconds:result.durationSeconds}));
 }finally{engine.dispose();}})().catch(error=>{console.error(error);process.exitCode=1;});

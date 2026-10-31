// Full workflow against an isolated profile and COPIES of a real WAV.
const { spawn } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { RecordingCatalog } = require('../dist-electron/electron/catalog.cjs');
const { inspectWav, encodeWav } = require('../dist-electron/shared/wav.js');
const root = path.resolve(__dirname, '..'), profile = path.join(root, 'artifacts', `workflow-smoke-${Date.now()}`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
function run(stage) { return new Promise((resolve,reject) => {
  const child = spawn(require('electron'), [path.join(root,'tests/electron-workflow-smoke.cjs'),profile,stage], { env, stdio:'inherit' });
  child.on('error',reject); child.on('exit',code => code===0 ? resolve() : reject(new Error(`Workflow ${stage}: exit ${code}`)));
}); }
(async()=>{
  const sourceDir = process.argv[2] || path.join(process.env.APPDATA, 'aliasai', 'recordings');
  const candidates = readdirSync(sourceDir).filter(name => name.endsWith('.wav') && existsSync(path.join(sourceDir,name.replace(/\.wav$/,'.json'))))
    .map(name => ({ name, duration:inspectWav(new Uint8Array(readFileSync(path.join(sourceDir,name)))).durationSeconds })).sort((a,b)=>a.duration-b.duration);
  if (!candidates.length) throw new Error('Сначала запишите короткий WAV.');
  const sourcePath = path.join(sourceDir,candidates[0].name), manifestPath = sourcePath.replace(/\.wav$/,'.json');
  const wav = readFileSync(sourcePath), manifest = readFileSync(manifestPath), raw = JSON.parse(manifest);
  const metadata = Object.fromEntries(['schemaVersion','startedAt','stopReason','limitSeconds','microphoneLabel','requested','trackSettings','audioContextSampleRate'].map(key => [key,raw[key]]));
  mkdirSync(profile,{ recursive:true });
  const catalog = await RecordingCatalog.open(profile), ids=[];
  for (let i=0;i<2;i++) {
    const sample = await catalog.save({ wav, metadata }); ids.push(sample.id);
    catalog.update({ id:sample.id, expectedRevision:0, word:`Контроль ${i+1}`, conditions:'Изолированный тест. Эталон намеренно условный.', referenceText:'Тестовый эталон, не измерение качества.', referenceStatus:'verified' });
  }
  catalog.close(); writeFileSync(path.join(profile,'fixture.json'),JSON.stringify({ids,duration:candidates[0].duration}));
  writeFileSync(path.join(profile,'input.wav'),new Uint8Array(encodeWav([Float32Array.from({length:48000},(_,i)=>.15*Math.sin(2*Math.PI*440*i/48000))],48000)));
  await run('workflow'); await run('restart');
  assert.deepEqual(readFileSync(sourcePath),wav); assert.deepEqual(readFileSync(manifestPath),manifest);
  console.info(`PASS: real source files unchanged. Workflow artifacts: ${profile}`);
})().catch(error=>{ console.error(error); process.exitCode=1; });

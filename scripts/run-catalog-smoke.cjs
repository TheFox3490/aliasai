const { spawn } = require('node:child_process');
const { mkdirSync, writeFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { encodeWav } = require('../dist-electron/shared/wav.js');
const profile = path.resolve(__dirname, `../artifacts/catalog-smoke-${Date.now()}`);
mkdirSync(path.join(profile, 'recordings'), { recursive: true });
const original = new Map();
for (const [id, seconds, startedAt] of [['legacy-first', 1, '2026-10-30T13:00:00Z'], ['legacy-second', 1.5, '2026-10-30T12:00:00Z']]) {
  const waveform = Float32Array.from({ length: 48000 * seconds }, (_, i) => .2 * Math.sin(2 * Math.PI * 440 * i / 48000));
  const wav = new Uint8Array(encodeWav([waveform], 48000));
  const metadata = { id, schemaVersion: 1, startedAt, stopReason: 'released', limitSeconds: 20,
    microphoneLabel: 'Синтетический микрофон для проверки каталога', requested: { deviceId: 'default', noiseSuppression: false, echoCancellation: false, autoGainControl: false },
    trackSettings: { sampleRate: 48000, channelCount: 1 }, audioContextSampleRate: 48000 };
  for (const [extension, content] of [['wav', wav], ['json', Buffer.from(JSON.stringify(metadata))]]) {
    const filename = path.join(profile, 'recordings', `${id}.${extension}`);
    writeFileSync(filename, content);
    original.set(filename, Buffer.from(content));
  }
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
function run(stage) {
  return new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [path.join(__dirname, '../tests/electron-catalog-smoke.cjs'), profile, stage], { env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Catalog smoke ${stage}: exit ${code}`)));
  });
}
(async () => {
  await run('edit');
  await run('restart');
  for (const [filename, content] of original) assert.deepEqual(readFileSync(filename), content, 'Legacy source files must remain unchanged');
  console.info(`PASS: source WAV/JSON unchanged. Catalog smoke artifacts: ${profile}`);
})().catch(error => { console.error(error); process.exitCode = 1; });

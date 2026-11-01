// Full Electron capture with a synthetic input file. Never opens the real microphone.
const { app, ipcMain } = require('electron');
const { mkdirSync, writeFileSync, readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { encodeWav, inspectWav } = require('../dist-electron/shared/wav.js');
const profile = path.resolve(__dirname, `../artifacts/audio-smoke-${Date.now()}`);
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
const fixture = path.join(profile, 'synthetic-input.wav');
const samples = Float32Array.from({ length: 48000 * 2 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 440 * i / 48000));
writeFileSync(fixture, new Uint8Array(encodeWav([samples], 48000)));
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', fixture);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let win;
let failed = false;
const js = code => win.webContents.executeJavaScript(code, true);
async function waitFor(code, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await js(code)) return; await sleep(50); }
  throw new Error(`Timeout: ${code}\n${await js('document.body.innerText')}`);
}
async function click(text) {
  await js(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
}
async function choose(label, value) {
  await js(`{const s=document.querySelector('select[aria-label=${JSON.stringify(label)}]'); s.value=${JSON.stringify(value)}; s.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await sleep(100);
}
function files() {
  const dir = path.join(profile, 'recordings');
  try { return readdirSync(dir).filter(name => name.endsWith('.json')).sort().map(name => JSON.parse(readFileSync(path.join(dir, name), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function ready(timeout = 10000) { await waitFor(`!document.querySelector('[data-ptt]').disabled && document.querySelector('[data-ptt]').textContent.includes('Удерживайте')`, timeout); }
async function micReady() { await waitFor(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Выключить микрофон'&&!b.disabled)`); }
async function review(timeout = 10000) { await waitFor(`document.querySelector('[data-take-step]')?.getAttribute('data-take-step')==='review'`, timeout); }
async function accept() { await click('Сохранить запись'); await waitFor(`document.querySelector('[data-take-step]')?.getAttribute('data-take-step')==='saved'`); }
async function repeat() { await click('Ещё дубль этого слова'); await ready(); }
async function keyDown() {
  await js('document.activeElement?.blur()');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F8' });
  await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);
}
function keyUp() { win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F8' }); }

app.on('browser-window-created', (_event, window) => {
  win = window;
  win.webContents.on('preload-error', (_event, _file, error) => { failed = true; console.error(error); });
  win.webContents.once('did-finish-load', () => run().catch(error => { console.error(error); app.exit(1); }));
});

async function run() {
  win.setTitle('AliasAI — автоматическая проверка');
  await waitFor(`!!document.querySelector('[data-take-step]')`);
  await choose('Клавиша разговора', 'F8');
  await click('Включить микрофон');
  await micReady();
  await waitFor(`document.querySelector('meter').value > 0.05`);
  await click('Выключить микрофон');
  const deviceId = await js(`Array.from(document.querySelector('select[aria-label="Микрофон"]').options).find(o=>o.value!=='default')?.value`);
  assert.ok(deviceId, 'A specific fake microphone must be selectable');
  await choose('Микрофон', deviceId);
  await choose('Лимит записи', '15');
  await click('Включить микрофон');
  await micReady();
  await js(`document.querySelector('[aria-label="Запись без слова"]').click()`);
  await click('Готов к записи');
  await ready();

  await keyDown();
  await sleep(1100);
  keyUp();
  await review();
  assert.equal(files().length, 0, 'A finished take must wait for explicit acceptance');
  await accept();
  let takes = files();
  assert.equal(takes.length, 1);
  assert.equal(takes[0].stopReason, 'released');
  assert.equal(takes[0].requested.deviceId, deviceId);
  assert.equal(takes[0].trackSettings.deviceId, deviceId);
  assert.equal(takes[0].requested.noiseSuppression, false);
  assert.equal(takes[0].trackSettings.noiseSuppression, false);
  const bytes = new Uint8Array(readFileSync(path.join(profile, 'recordings', `${takes[0].id}.wav`)));
  const info = inspectWav(bytes);
  assert.ok(info.durationSeconds > 0.8 && info.durationSeconds < 2);
  const rejected = await js(`(async()=>{const original=await window.aliasAI.readRecordingAudio(${JSON.stringify(takes[0].id)});const count=Math.floor(${info.sampleRate}*.49)*2;const wav=original.slice(0,44+count);const header=new DataView(wav.buffer);header.setUint32(4,wav.length-8,true);header.setUint32(40,count,true);try{await window.aliasAI.saveRecording({wav,metadata:${JSON.stringify(takes[0])}});return '';}catch(error){return error.message;}})()`);
  assert.match(rejected,/0,5 с/);assert.equal(files().length,1,'IPC must refuse a short new capture without creating files');
  let energy = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 44; offset < bytes.length; offset += 2) energy += (view.getInt16(offset, true) / 32768) ** 2;
  assert.ok(Math.sqrt(energy / info.samples) > 0.03, 'Captured WAV must contain the synthetic signal');
  const decoded = await js(`(async()=>{ const a=document.querySelector('audio'); await a.play(); await new Promise(r=>setTimeout(r,200)); const t=a.currentTime; a.pause(); return {t,duration:a.duration,error:a.error?.message}; })()`);
  assert.ok(decoded.t > 0 && Number.isFinite(decoded.duration) && !decoded.error);
  console.info('PASS: selected microphone → PTT keyboard → non-silent PCM WAV + metadata → playback');

  await repeat();
  const rect = await js(`(()=>{const r=document.querySelector('[data-ptt]').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  win.webContents.sendInputEvent({ type: 'mouseDown', ...rect, button: 'left', clickCount: 1 });
  await waitFor(`document.querySelector('[data-ptt]').textContent.includes('Идёт запись')`);
  await sleep(700);
  win.webContents.sendInputEvent({ type: 'mouseUp', x: 5, y: 5, button: 'left', clickCount: 1 });
  await review();await accept();
  assert.equal(files().length, 2, 'Release outside the button yields a take accepted explicitly');
  console.info('PASS: pointer capture handles release outside the PTT button');

  await repeat();await keyDown();
  await sleep(700);
  await js(`window.dispatchEvent(new Event('blur'))`);
  await review();await accept();
  keyUp();
  takes = files();
  assert.equal(takes.length, 3);
  assert.equal(takes[2].stopReason, 'blur');
  console.info('PASS: losing focus stops and saves the held interval');

  await repeat();await keyDown();
  await review(18000); // The hard 15-second audio-thread limit, without a key release.
  keyUp();
  await accept();
  takes = files();
  assert.equal(takes.length, 4);
  assert.equal(takes[3].durationSeconds, 15);
  assert.equal(takes[3].stopReason, 'max-duration');
  console.info('PASS: exact 15-second cap without releasing the key');

  assert.equal(await js(`window.aliasAI.saveRecording({wav:new Uint8Array(2),metadata:{}}).then(()=>false,()=>true)`), true);
  // Simulate a disk failure in the test process, then restore real storage for retry.
  const { RecordingCatalog } = require('../dist-electron/electron/catalog.cjs');
  const store = await RecordingCatalog.open(profile);
  app.on('will-quit', () => store.close());
  let failNextSave = true;
  ipcMain.removeHandler('recordings:save');
  ipcMain.handle('recordings:save', async (_event, request) => {
    if (failNextSave) { failNextSave = false; throw new Error('Simulated disk failure'); }
    return store.save(request);
  });
  await repeat();await keyDown();
  await sleep(700);
  keyUp();
  await review();await click('Сохранить запись');
  await waitFor(`document.querySelector('[role="status"]').textContent.includes('Не удалось сохранить')`);
  assert.equal(files().length, 4);
  assert.equal(await js(`!!document.querySelector('[data-ptt]')`), false);
  await click('Повторить сохранение');
  await waitFor(`document.querySelector('[data-take-step]')?.getAttribute('data-take-step')==='saved'`);
  assert.equal(files().length, 5);
  console.info('PASS: invalid WAV rejected; failed save retains audio, prevents overwrite, and can be retried');

  assert.equal(await js(`navigator.mediaDevices.getUserMedia({video:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return false},()=>true)`), true);
  await click('Выключить микрофон');
  await js(`localStorage.setItem('aliasai.capture.v1', JSON.stringify({...JSON.parse(localStorage.getItem('aliasai.capture.v1')),deviceId:'missing-test-device'}))`);
  await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
  await waitFor(`!!document.querySelector('[data-take-step]')`);
  await click('Включить микрофон');
  await waitFor(`document.querySelector('[role="status"]').textContent.includes('недоступен')`);
  assert.equal(await js(`!!document.querySelector('[data-ptt]')`), false);
  assert.equal(files().length, 5);
  assert.equal(failed, false);
  console.info('PASS: camera denied; missing selected microphone does not silently fall back');
  console.info(`Audio smoke artifacts: ${profile}`);
  app.exit(0);
}

// A bounded deadline also catches a startup/preload failure before run() begins.
setTimeout(() => { console.error('Audio smoke timed out'); app.exit(1); }, 60000).unref();
require('../dist-electron/electron/main.cjs');

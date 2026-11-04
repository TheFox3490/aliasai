// Run with Electron from the project root. The test uses a fresh profile and a local HTTP fixture.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdtempSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const userData = mkdtempSync(path.join(root, 'artifacts/studio-ui-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const received = [];
let failNormalization = false;
let answerGate, normalizationGate;
function gate() {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  return { waiting, release };
}
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer fixture-key');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.model, 'fixture-text');
    assert.ok(body.messages.every(message => typeof message.content === 'string'));
    received.push(body.messages);
    const system = body.messages[0].content;
    const check = system.includes('Проверка подключения') || system.includes('одним словом');
    const normalization = system.includes('подготавливаешь русский текст');
    if (!check) await (normalization ? normalizationGate : answerGate)?.waiting;
    const content = check ? 'Готов.' : normalization ? (failNormalization ? '' : 'Код ноль ноль четыре два.') : 'Код 0042.';
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ model: 'fixture-text', choices: [{ finish_reason: 'stop', message: { content } }] }));
  } catch (error) { res.writeHead(400); res.end(String(error)); }
});

function waitForLoad(win) { return new Promise(resolve => win.webContents.once('did-finish-load', resolve)); }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function run(win) {
  win.webContents.setAudioMuted(true);
  const js = source => win.webContents.executeJavaScript(source, true);
  const wait = async (expression, timeout = 20000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await js(`Boolean(${expression})`)) return; await pause(80); }
    throw Error(`Timeout: ${expression}\n${await js('document.body.innerText')}`);
  };
  const click = title => js(`Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()===${JSON.stringify(title)}).click()`);
  const choose = (label, value) => js(`{const e=document.querySelector('[aria-label=${JSON.stringify(label)}]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await wait('window.aliasAI && document.querySelector("[role=tab]")');
  await click('Синтез');
  await js(`{ const e=document.querySelector('textarea[aria-label="Исходный текст"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Код 0042. Компас.'); e.dispatchEvent(new Event('input',{bubbles:true})); }`);
  await click('Нормализовать');
  await wait(`document.querySelector('textarea[aria-label="Подготовленный текст"]').value.includes('ноль ноль четыре два')`);
  await js(`document.querySelector('textarea[aria-label="Подготовленный текст"]').setSelectionRange(0,25)`);
  const expected = await js(`document.querySelector('textarea[aria-label="Подготовленный текст"]').value.slice(0,25)`);
  await click('Озвучить подготовленный');
  await wait(`document.querySelector('.studio-clip audio')?.readyState >= 1`);
  const saved = await js('window.aliasAI.listSyntheses()');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].text, expected);
  assert.equal(saved[0].original, 'Код 0042. Компас.');
  const wavBase64 = await js(`window.aliasAI.readSynthesisAudio(${JSON.stringify(saved[0].id)}).then(bytes=>btoa(Array.from(bytes,b=>String.fromCharCode(b)).join('')))`);

  const draft = await js(`document.querySelector('textarea[aria-label="Подготовленный текст"]').value`);
  await choose('Движок синтеза', 'omni');
  await click('Озвучить подготовленный');
  await wait(`document.querySelector('[aria-label="Время операции"]')`);
  await pause(1800);
  await click('Остановить');
  await wait(`document.querySelector('.studio-panel [role="alert"]')?.textContent.includes('Операция отменена')`);
  assert.equal((await js('window.aliasAI.listSyntheses()')).length, 1);
  await click('Озвучить подготовленный');
  await wait(`document.querySelector('[aria-label="Время операции"]')`);
  await click('Модели');
  await wait(`document.querySelector('[aria-label="Синтез речи"]').hidden`);
  await click('Синтез');
  assert.equal(await js(`document.querySelector('[aria-label="Исходный текст"]').value`), saved[0].original);
  assert.equal(await js(`document.querySelector('[aria-label="Подготовленный текст"]').value`), draft);
  assert.equal(await js(`document.querySelector('[aria-label="Движок синтеза"]').value`), 'omni');
  await wait(`document.querySelector('[aria-label="Время операции"]')`);
  await click('Модели');
  const until = Date.now() + 90000;
  let duringOtherTab;
  do { duringOtherTab = await js('window.aliasAI.listSyntheses()'); if (duringOtherTab.length === 2) break; await pause(400); } while (Date.now() < until);
  assert.equal(duringOtherTab.length, 2, await js(`document.querySelector('[aria-label="Синтез речи"]').textContent`));
  assert.equal(duringOtherTab[0].model, 'omni');
  await click('Синтез');
  await wait(`document.querySelectorAll('.studio-clip').length === 2`);
  assert.equal(await js(`Array.from(document.querySelectorAll('.studio-clip audio')).every(audio=>audio.paused)`), true);

  await click('Модели');
  assert.equal(await js('document.querySelectorAll(".studio-profile").length'), 2);
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const profile = await js(`window.aliasAI.saveModelProfile(${JSON.stringify({kind:'http', name:'Тестовая модель', model:'fixture-text', contextSize:8192, audio:false, reasoning:'none', endpoint, key:'fixture-key'})})`);
  assert.equal(profile.key, undefined);
  assert.equal(await js(`window.aliasAI.testModelProfile(${JSON.stringify(profile.id)})`), 'Готов.');
  assert.equal((await js(`window.aliasAI.normalizeText('Код 0042.',${JSON.stringify({method:'llm',latin:'cyrillic',profileId:profile.id})})`)).text, 'Код ноль ноль четыре два.');

  const reload = waitForLoad(win); win.reload(); await reload;
  await wait('document.querySelector("[role=tab]")');
  await click('Диалог');
  await wait(`Array.from(document.querySelector('[aria-label="Модель собеседника"]').options).some(option=>option.textContent==='Тестовая модель')`);
  await choose('Модель собеседника', profile.id);
  assert.equal(await js(`document.querySelector('[aria-label="Вход диалога"]').value`), 'asr');
  await click('Новый диалог');
  await wait(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  const dialogueId = await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  await choose('Модель озвучки', 'silero');
  await wait(`!document.querySelector('[aria-label="Модель озвучки"]').disabled`);
  const options = await js(`Array.from(document.querySelector('[aria-label="Нормализация"]').options, option=>option.value)`);
  assert.deepEqual(options, ['none','rules','llm']);
  const meta = { schemaVersion:1, startedAt:new Date().toISOString(), stopReason:'released', limitSeconds:20, microphoneLabel:'Fixture',
    requested:{deviceId:'default',noiseSuppression:false,echoCancellation:false,autoGainControl:false}, trackSettings:{},audioContextSampleRate:48000 };
  const send = `window.aliasAI.sendDialogue({dialogueId:${JSON.stringify(dialogueId)},wav:Uint8Array.from(atob(${JSON.stringify(wavBase64)}),c=>c.charCodeAt(0)),metadata:${JSON.stringify(meta)}})`;
  const oldReply = `document.querySelector('.dialogue-assistant')`;
  const newReply = `Array.from(document.querySelectorAll('.dialogue-assistant')).at(-1)`;
  for (const mode of ['none','rules','llm']) {
    if (mode === 'llm') {
      await choose('Нормализация', 'llm'); await wait(`document.querySelector('[aria-label="Модель нормализации"]') && !document.querySelector('[aria-label="Модель нормализации"]').disabled`);
      await choose('Модель нормализации', profile.id);
    } else await choose('Нормализация', mode);
    await wait(`!document.querySelector('[aria-label="Нормализация"]').disabled`);
    const config = await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`);
    assert.equal(config.config.speech.normalization.method, mode);
    if (mode === 'llm') {
      answerGate = gate();
      normalizationGate = gate();
      await js(`void (window.pendingDialogue = ${send})`);
      await wait(`document.body.innerText.includes('Модель готовит ответ…')`);
      assert.equal(await js(`${oldReply}.querySelector('.voice-play').disabled`), false);
      await js(`${oldReply}.querySelector('.voice-play').click()`);
      await wait(`!${oldReply}.querySelector('audio').paused`);
      answerGate.release();
      await wait(`${newReply}?.querySelector('.voice-time').textContent.includes('Генерация голоса…')`);
      assert.equal(await js(`!!${newReply}.querySelector('.dialogue-turn-meta')`), false);
      assert.equal(await js(`${oldReply}.querySelector('.voice-play').disabled`), false);
      normalizationGate.release();
      await js('window.pendingDialogue');
      await wait(`${newReply}.querySelector('.dialogue-turn-meta')?.textContent.includes('с целиком')`);
    } else await js(send);
    const turn = (await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`)).turns.at(-1);
    assert.equal(turn.reply, 'Код 0042.');
    assert.equal(turn.tts, 'ready', turn.speechError);
    assert.equal(turn.synthesis.text, mode === 'none' ? 'Код 0042.' : 'Код ноль ноль четыре два.');
  }
  failNormalization = true;
  await js(send);
  const failedSpeech = (await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`)).turns.at(-1);
  assert.equal(failedSpeech.reply, 'Код 0042.');
  assert.equal(failedSpeech.status, 'completed');
  assert.equal(failedSpeech.tts, 'failed');
  await click('Синтез');
  await wait(`document.querySelectorAll('.studio-clip').length===5`);
  assert.ok(received.length >= 6);
  assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
  console.log('PASS: real Electron tabs, selected text, OmniVoice cancel and background completion, retained drafts, encrypted HTTP profile, all dialogue modes, WAV playback and history.');
  app.quit();
}

server.listen(0, '127.0.0.1', () => {
  app.once('browser-window-created', (_event, win) => {
    waitForLoad(win).then(() => run(win)).catch(error => { console.error(error); app.exit(1); });
  });
  require('../dist-electron/electron/main.cjs');
});
app.on('will-quit', () => server.close());

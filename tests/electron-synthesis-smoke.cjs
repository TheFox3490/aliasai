// Run with Electron from the project root. The test uses a fresh profile and a local HTTP fixture.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdtempSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const compiled = path.resolve(process.env.ALIASAI_TEST_COMPILED ?? path.join(__dirname, '../dist-electron'));
const { encodeWav } = require(path.join(compiled, 'shared/wav.js'));
const { deepseekProfileId, grokStt1Id, grokStt2Id, grokTtsId, routerQwenTtsId } = require(path.join(compiled, 'shared/model-profiles.js'));
const wav = Buffer.from(encodeWav([Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * .1) * .12)], 24000));

const root = path.resolve(__dirname, '..');
const userData = mkdtempSync(path.join(root, 'artifacts/studio-ui-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const received = [];
const settings = [];
let failNormalization = false, failAnswer = false, failTts = false;
let answerGate, normalizationGate;
function gate() {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  return { waiting, release };
}
const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    if (req.url === '/aliasai/normalize') {
      return res.end(JSON.stringify({ text: JSON.parse(raw).text.replace('0042', 'ноль ноль четыре два') }));
    }
    assert.equal(req.headers.authorization, 'Bearer fixture-key');
    if (req.url === '/v1/audio/transcriptions') {
      assert.match(req.headers['content-type'], /^multipart\/form-data/);
      assert.ok(raw.includes('name="model"') && raw.includes('fixture-asr') && raw.includes(wav));
      return res.end(JSON.stringify({ text: 'Код ноль ноль четыре два.', model: 'fixture-asr' }));
    }
    if (req.url === '/v1/audio/speech') {
      if (failTts) { res.writeHead(503); return res.end(); }
      const body = JSON.parse(raw);
      assert.ok(body.input);
      assert.ok(['eugene', 'reference'].includes(body.voice));
      if (body.model === 'fixture-pcm') {
        await pause(3500);
        res.setHeader('Content-Type', 'audio/pcm');
        return res.end(wav.subarray(44));
      }
      assert.equal(body.model, 'silero');
      res.setHeader('Content-Type', 'audio/wav');
      return res.end(wav);
    }
    assert.equal(req.url, '/v1/chat/completions');
    const body = JSON.parse(raw);
    assert.equal(body.model, 'fixture-text');
    assert.ok(body.messages.every(message => typeof message.content === 'string'));
    received.push(body.messages);
    const system = body.messages[0].content;
    const check = system.includes('Проверка подключения') || system.includes('одним словом');
    const normalization = system.includes('подготавливаешь русский текст');
    if (!check) settings.push({ normalization, hasLimit: Object.hasOwn(body, 'max_tokens'), maxTokens: body.max_tokens,
      effort: body.reasoning_effort, temperature: body.temperature, topP: body.top_p, topK: body.top_k });
    if (!check) await (normalization ? normalizationGate : answerGate)?.waiting;
    if (failAnswer && !normalization && !check) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Fixture offline' } }));
    }
    const content = check ? 'Готов.' : normalization ? (failNormalization ? '' : 'Код ноль ноль четыре два.') : 'Код 0042.';
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ model: 'fixture-text', choices: [{ finish_reason: 'stop', message: {
      content, ...(normalization ? { reasoning_content: 'Читаю код по цифрам.' } : {}),
    } }] }));
  } catch (error) { res.writeHead(400); res.end(String(error)); }
});

function waitForLoad(win) { return new Promise(resolve => win.webContents.once('did-finish-load', resolve)); }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function run(win) {
  win.webContents.setAudioMuted(true);
  const js = async source => {
    try { return await win.webContents.executeJavaScript(source, true); }
    catch (error) { throw new Error(`Renderer script failed: ${source.slice(0, 500)}`, { cause: error }); }
  };
  const wait = async (expression, timeout = 20000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await js(`Boolean(${expression})`)) return; await pause(80); }
    throw Error(`Timeout: ${expression}\n${await js('document.body.innerText')}`);
  };
  const click = title => js(`Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()===${JSON.stringify(title)}).click()`);
  const choose = (label, value) => js(`{const e=document.querySelector('[aria-label=${JSON.stringify(label)}]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await wait('window.aliasAI && document.querySelector("[role=tab]")');
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const saveProfile = fields => js(`window.aliasAI.saveModelProfile(${JSON.stringify({
    contextSize:8192, audio:false, endpoint, key:'fixture-key', ...fields
  })})`);
  await saveProfile({ id:'silero', role:'tts', name:'Тестовый WAV', model:'silero', voice:'eugene' });
  await saveProfile({ id:'omni', role:'tts', name:'Тестовый PCM', model:'fixture-pcm', voice:'reference', format:'pcm', pcmSampleRate:24000 });
  const asrProfile = await saveProfile({ role:'asr', name:'Тестовый ASR', model:'fixture-asr' });
  const reloadProfiles = waitForLoad(win); win.reload(); await reloadProfiles;
  await wait('document.querySelector("[role=tab]")');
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
  const modal = `document.querySelector('.model-profile-dialog')`;
  const fixtureRow = `Array.from(document.querySelectorAll('.studio-profile')).find(row => row.textContent.includes('Тестовая модель'))`;
  const fill = (name, value, panel = modal) => js(`{
    const input = ${panel}.querySelector('[name=${JSON.stringify(name)}]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles:true }));
  }`);
  assert.equal(await js('document.querySelectorAll(".models-group").length'), 3);
  assert.equal(await js(`!!${modal}`), false);
  await click('Добавить профиль');
  await wait(`${modal}?.open`);
  assert.equal(await js(`${modal}.querySelector('details').open`), false);
  await fill('name', 'Тестовая модель');
  await fill('model', 'fixture-text');
  await fill('endpoint', endpoint);
  await fill('key', 'fixture-key');
  await click('Создать профиль');
  await wait(`!${modal} && ${fixtureRow}`);
  const profile = await js(`window.aliasAI.listModelProfiles().then(profiles => profiles.find(profile => profile.name === 'Тестовая модель'))`);
  assert.equal(profile.key, undefined);
  await js(`${fixtureRow}.querySelector('button:last-child').click()`);
  await wait(`${modal}?.open`);
  assert.equal(await js(`${modal}.querySelector('[name="name"]').value`), 'Тестовая модель');
  await fill('name', 'Отменённый черновик');
  await click('Отмена');
  await wait(`!${modal}`);
  await js(`${fixtureRow}.querySelector('button:last-child').click()`);
  await wait(`${modal}?.open`);
  assert.equal(await js(`${modal}.querySelector('[name="name"]').value`), 'Тестовая модель');
  const work = `${modal}.querySelector('form')`;
  const section = name => `Array.from(${work}.querySelectorAll('.model-generation-section')).find(el => el.querySelector('legend').textContent === ${JSON.stringify(name)})`;
  const reply = section('Ответ');
  const normalization = section('Нормализация');
  const preserve = section('preserve_thinking');
  const json = () => js(`JSON.parse(${work}.querySelector('[role="tabpanel"]:not([hidden]) .model-request-json').textContent)`);
  const openSettingsTab = title => js(`Array.from(${work}.querySelectorAll('[role="tab"]')).find(tab => tab.textContent === ${JSON.stringify(title)}).click()`);
  const select = (panel, label, value) => js(`{
    const input = Array.from(${panel}.querySelectorAll('label')).find(label => label.firstChild.textContent.trim() === ${JSON.stringify(label)}).querySelector('select');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('change',{bubbles:true}));
  }`);
  const requestCount = received.length;
  await js(`${work}.querySelector('details > summary').click()`);
  const wavSwitch = `${work}.querySelector('[role="switch"][aria-label="Отправлять WAV на сервер"]')`;
  const previewMode = `${work}.querySelector('[role="tabpanel"]:not([hidden]) [aria-label="Вид запроса для примера"]')`;
  assert.equal(await js(`${wavSwitch}.checked`), false);
  await js(`${wavSwitch}.click()`);
  assert.equal(await js(`${previewMode}.querySelector('option[value="audio"]').textContent`), 'WAV');
  await js(`${wavSwitch}.click()`);
  assert.equal(await js(`!!${previewMode}`), false);
  assert.equal((await json()).reasoning_effort, undefined);
  assert.equal(Object.hasOwn(await json(), 'temperature'), false);
  assert.equal(await js(`Array.from(${work}.querySelectorAll('label')).some(el => el.firstChild.textContent.trim() === 'Формат управления thinking')`), false);
  await select(reply, 'Thinking', 'manual');
  await select(work, 'Формат управления thinking', 'qwen-template');
  await select(reply, 'enable_thinking', 'true');
  assert.deepEqual((await json()).chat_template_kwargs, { enable_thinking: true });
  assert.equal((await json()).reasoning_effort, undefined);
  await select(reply, 'enable_thinking', '');
  await select(reply, 'reasoning_effort', 'low');
  assert.equal((await json()).chat_template_kwargs, undefined);
  await select(preserve, 'Поле истории', 'reasoning_details');
  assert.equal((await json()).chat_template_kwargs, undefined);
  await select(preserve, 'chat_template_kwargs.preserve_thinking', 'false');
  const sampling = `${work}.querySelector('[role="tabpanel"]:not([hidden]) .model-generation-details')`;
  await js(`${sampling}.querySelector('summary').click()`);
  assert.ok(await js(`{
    const fields = ${sampling};
    const top = name => fields.querySelector('[name="' + name + '"]').getBoundingClientRect().top;
    Math.abs(top('top_k') - top('min_p')) < 1;
  }`));
  await fill('temperature', '99999', sampling);
  assert.equal((await json()).temperature, 2);
  await fill('temperature', '0', sampling);
  for (const [name, input, expected] of [
    ['top_p', '99999', 1], ['top_k', '99999', 4096], ['repeat_last_n', '99999', 32768],
    ['presence_penalty', '-99999', -2], ['repeat_penalty', '0.5', 0.5], ['seed', '99999999999', 4294967295],
  ]) {
    await fill(name, input, sampling);
    assert.equal((await json())[name], expected);
    await fill(name, '', sampling);
    assert.equal(Object.hasOwn(await json(), name), false);
  }
  const repeatPenalty = `${sampling}.querySelector('[name="repeat_penalty"]')`;
  await js(`${repeatPenalty}.focus()`);
  await fill('repeat_penalty', '0', sampling);
  assert.equal(Object.hasOwn(await json(), 'repeat_penalty'), false);
  await js(`${repeatPenalty}.blur()`);
  assert.equal((await json()).repeat_penalty, 0.01);
  await fill('repeat_penalty', '', sampling);
  await select(reply, 'Лимит, токены', 'server');
  await fill('top_p', '0.82', sampling);
  const example = await json();
  assert.equal(example.reasoning_effort, 'low');
  assert.equal(example.temperature, 0);
  assert.equal(example.top_p, 0.82);
  assert.equal(Object.hasOwn(example, 'max_tokens'), false);
  assert.deepEqual(example.chat_template_kwargs, { preserve_thinking: false });
  assert.equal(example.messages[2].reasoning_details[0].type, 'reasoning.summary');
  assert.ok(await js(`${work}.querySelector('.model-request-json .json-key') && ${work}.querySelector('.model-request-json').textContent.split(String.fromCharCode(10))[1].startsWith('  ')`));
  assert.ok(!JSON.stringify(example).includes('fixture-key'));
  await openSettingsTab('Нормализация');
  await js(`${sampling}.querySelector('summary').click()`);
  await fill('normalizationTemperature', '0.6', sampling);
  await select(normalization, 'Лимит, токены', 'manual');
  await fill('normalizationMaxTokens', '7890');
  await fill('top_k', '0', sampling);
  const normalizedExample = await json();
  assert.equal(normalizedExample.reasoning_effort, undefined);
  assert.equal(normalizedExample.chat_template_kwargs, undefined);
  assert.equal(normalizedExample.temperature, 0.6);
  assert.equal(normalizedExample.max_tokens, 7890);
  assert.equal(normalizedExample.top_k, 0);
  assert.equal(Object.hasOwn(normalizedExample, 'top_p'), false);
  assert.equal(normalizedExample.messages.length, 2);

  await js(`Array.from(${work}.querySelectorAll('[role="tabpanel"]:not([hidden]) button')).find(button => button.textContent === 'Сбросить по умолчанию').click()`);
  const normalizedDefaults = await json();
  assert.equal(normalizedDefaults.max_tokens, 6144);
  assert.equal(Object.hasOwn(normalizedDefaults, 'top_k'), false);
  assert.equal(Object.hasOwn(normalizedDefaults, 'temperature'), false);
  await openSettingsTab('Ответ');
  assert.deepEqual(await json(), example);
  await select(reply, 'Thinking', 'server');
  await fill('temperature', '', sampling);
  const defaults = await json();
  assert.equal(Object.hasOwn(defaults, 'temperature'), false);
  assert.equal(Object.hasOwn(defaults, 'reasoning_effort'), false);
  assert.deepEqual(defaults.chat_template_kwargs, { preserve_thinking: false });
  assert.equal(received.length, requestCount);
  const [width, height] = win.getContentSize();
  win.setSize(...win.getMinimumSize());
  await wait('innerHeight <= 600');
  await js(`${modal}.querySelector('details').open = true`);
  assert.equal(await js(`${modal}.querySelector('details').open && ${modal}.querySelector('footer').getBoundingClientRect().bottom <= innerHeight`), true);
  const longModel = 'm'.repeat(200);
  await fill('model', longModel);
  await js(`${wavSwitch}.click()`);
  await js(`{
    const input = ${previewMode};
    input.value = 'audio';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  assert.equal((await json()).model, longModel);
  assert.equal((await json()).messages[1].content[0].type, 'input_audio');
  assert.ok(await js(`{
    const preview = ${work}.querySelector('[role="tabpanel"]:not([hidden]) .model-request-json');
    const fields = ${work}.querySelector('.model-profile-fields');
    preview.clientHeight > 320 && preview.scrollHeight <= preview.clientHeight &&
      preview.scrollWidth <= preview.clientWidth && fields.scrollHeight > fields.clientHeight;
  }`));
  win.webContents.focus();
  win.webContents.sendInputEvent({ type:'keyDown', keyCode:'Escape' });
  win.webContents.sendInputEvent({ type:'keyUp', keyCode:'Escape' });
  await wait(`!${modal}`);
  win.setContentSize(width, height);
  await js(`${fixtureRow}.querySelector('button').click()`);
  await wait(`${fixtureRow}?.querySelector('[role="status"]')?.textContent.includes('Подключение работает · Готов.')`);
  assert.equal((await js(`window.aliasAI.normalizeText('Код 0042.',${JSON.stringify({method:'llm',latin:'cyrillic',profileId:profile.id})})`)).text, 'Код ноль ноль четыре два.');

  const reload = waitForLoad(win); win.reload(); await reload;
  await wait('document.querySelector("[role=tab]")');
  await click('Диалог');
  await wait(`Array.from(document.querySelector('[aria-label="Модель собеседника"]').options).some(option=>option.textContent==='Тестовая модель')`);
  const selected = label => js(`document.querySelector('[aria-label=${JSON.stringify(label)}]').value`);
  const hasOption = (label, id) => js(`Array.from(document.querySelector('[aria-label=${JSON.stringify(label)}]').options).some(option => option.value === ${JSON.stringify(id)})`);
  await choose('Модель собеседника', deepseekProfileId);
  assert.equal(await selected('ASR диалога'), grokStt2Id);
  assert.equal(await selected('Модель озвучки'), grokTtsId);
  assert.equal(await hasOption('ASR диалога', grokStt1Id), true);
  assert.equal(await hasOption('Модель озвучки', routerQwenTtsId), true);
  await choose('Модель собеседника', 'gemma4-e4b');
  assert.equal(await selected('ASR диалога'), 'gigaam-v3-ctc');
  assert.equal(await selected('Модель озвучки'), 'off');
  await choose('Модель собеседника', profile.id);
  await choose('ASR диалога', asrProfile.id);
  assert.equal(await js(`document.querySelector('[aria-label="Вход диалога"]').value`), 'asr');
  await click('Новый диалог');
  await wait(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  const dialogueId = await js(`document.querySelector('[data-dialogue-id]').dataset.dialogueId`);
  await choose('Модель озвучки', 'silero');
  await wait(`!document.querySelector('[aria-label="Модель озвучки"]').disabled`);
  const options = await js(`Array.from(document.querySelector('[aria-label="Нормализация"]').options, option=>option.value)`);
  assert.deepEqual(options, ['none','rules','llm']);
  const meta = { schemaVersion:1, startedAt:new Date().toISOString(), stopReason:'released', limitSeconds:20, microphoneLabel:'Fixture',
    requested:{deviceId:'default',noiseSuppression:false,echoCancellation:false,autoGainControl:false}, trackSettings:{},audioContextSampleRate:24000 };
  const send = `window.aliasAI.sendDialogue({dialogueId:${JSON.stringify(dialogueId)},wav:Uint8Array.from(atob(${JSON.stringify(wavBase64)}),c=>c.charCodeAt(0)),metadata:${JSON.stringify(meta)}})`;
  const oldReply = `document.querySelector('.dialogue-assistant')`;
  const newReply = `Array.from(document.querySelectorAll('.dialogue-assistant')).at(-1)`;
  for (const mode of ['none','rules','llm']) {
    if (mode === 'rules') {
      const updated = await saveProfile({ id: profile.id, name:'Тестовая модель', model:'fixture-text',
        maxTokens: null, normalizationMaxTokens: 5678, reasoningEffort:'medium', temperature:0, normalizationTemperature:0.6,
        sampling:{ top_p:0.82 }, normalizationSampling:{ top_k:0 } });
      assert.equal(updated.reasoningEffort, 'medium');
      assert.equal(updated.normalizationReasoningEffort, undefined);
    }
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
    assert.equal(turn.normalization.config.method, mode);
    assert.equal(turn.normalization.text, turn.synthesis.text);
    assert.equal(turn.normalization.reasoning_content, mode === 'llm' ? 'Читаю код по цифрам.' : undefined);
    assert.equal(turn.reasoning_content, undefined);
    if (mode === 'rules') assert.deepEqual(settings.at(-1), { normalization:false, hasLimit:false, maxTokens:undefined, effort:'medium', temperature:0, topP:0.82, topK:undefined });
    if (mode === 'llm') assert.deepEqual(settings.at(-1), { normalization:true, hasLimit:true, maxTokens:5678, effort:undefined, temperature:0.6, topP:undefined, topK:0 });
  }
  await wait(`${newReply}.querySelector('[data-normalization-reasoning]')`);
  assert.equal(await js(`${newReply}.querySelector('[data-normalization]').open`), false);
  await js(`${newReply}.querySelector('[data-normalization] > summary').click()`);
  assert.equal(await js(`${newReply}.querySelector('[data-normalization-mode]').textContent.trim()`), 'Нейросеть · Тестовая модель');
  assert.equal(await js(`${newReply}.querySelector('[data-normalization-text]').textContent`), 'Код ноль ноль четыре два.');
  assert.equal(await js(`${newReply}.querySelector('[data-normalization-reasoning] p').textContent`), 'Читаю код по цифрам.');
  failNormalization = true;
  await js(send);
  const failedSpeech = (await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`)).turns.at(-1);
  assert.equal(failedSpeech.reply, 'Код 0042.');
  assert.equal(failedSpeech.status, 'completed');
  assert.equal(failedSpeech.tts, 'failed');
  failAnswer = true;
  await js(send);
  await wait(`document.querySelector('[data-dialogue-error="generation"]')`);
  const failed = (await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`)).turns.at(-1);
  assert.equal(failed.status, 'failed');
  failAnswer = false;
  await click('Повторить записанную реплику');
  await wait(`document.querySelectorAll('.dialogue-assistant').length === 5`);
  const retried = (await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`)).turns.at(-1);
  assert.equal(retried.environment.sourceSha256, failed.environment.sourceSha256);
  assert.equal(retried.status, 'completed');
  await wait(`!document.querySelector('[aria-label="Модель озвучки"]').disabled`);
  failNormalization = false;
  failTts = true;
  await js(send);
  const failedTts = (await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`)).turns.at(-1);
  assert.equal(failedTts.tts, 'failed');
  assert.equal(failedTts.synthesis, undefined);
  assert.equal(failedTts.normalization.text, 'Код ноль ноль четыре два.');
  assert.equal(failedTts.normalization.reasoning_content, 'Читаю код по цифрам.');
  // Older dialogue rows only have a synthesis ID. The saved clip carries the normalization.
  const dialogueDb = new DatabaseSync(path.join(userData, 'dialogues.sqlite'));
  try {
    const row = dialogueDb.prepare('SELECT data FROM turns WHERE dialogue_id=? ORDER BY rowid LIMIT 1').get(dialogueId);
    const legacy = JSON.parse(row.data);
    delete legacy.normalization;
    dialogueDb.prepare('UPDATE turns SET data=? WHERE id=?').run(JSON.stringify(legacy), legacy.id);
  } finally { dialogueDb.close(); }
  const restored = (await js(`window.aliasAI.getDialogue(${JSON.stringify(dialogueId)})`)).turns;
  assert.equal(restored[0].normalization.config.method, 'none');
  assert.equal(restored[0].normalization.text, restored[0].synthesis.text);
  assert.equal(restored.at(-1).normalization.reasoning_content, 'Читаю код по цифрам.');
  const recording = await js(`window.aliasAI.saveRecording({wav:Uint8Array.from(atob(${JSON.stringify(wavBase64)}),c=>c.charCodeAt(0)),metadata:${JSON.stringify(meta)}})`);
  const run = await js(`window.aliasAI.transcribeRecording(${JSON.stringify(recording.id)}, 8, ${JSON.stringify(asrProfile.id)})`);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.config.pipeline, 'http-asr-v1');
  assert.equal(run.text, 'Код ноль ноль четыре два.');
  assert.equal(run.coldModel, null);
  const oldCloud = await js(`window.aliasAI.createDialogue(${JSON.stringify({
    mode: 'asr', asr: grokStt1Id, profileId: deepseekProfileId,
    speech: { model: routerQwenTtsId, voice: 'loongjohn', normalization: { method: 'none', latin: 'preserve' } }
  })})`);
  await wait(`Array.from(document.querySelector('[aria-label="Сохранённый диалог"]').options).some(option => option.value === ${JSON.stringify(oldCloud.id)})`);
  await choose('Сохранённый диалог', oldCloud.id);
  await wait(`document.querySelector('[data-dialogue-id]').dataset.dialogueId === ${JSON.stringify(oldCloud.id)}`);
  assert.equal(await selected('ASR диалога'), grokStt1Id);
  assert.equal(await selected('Модель озвучки'), routerQwenTtsId);
  await click('Новый диалог');
  await wait(`document.querySelector('[data-dialogue-id]').dataset.dialogueId !== ${JSON.stringify(oldCloud.id)}`);
  assert.equal(await selected('ASR диалога'), grokStt2Id);
  assert.equal(await selected('Модель озвучки'), grokTtsId);
  const oldCloudAfter = await js(`window.aliasAI.getDialogue(${JSON.stringify(oldCloud.id)})`);
  assert.deepEqual(oldCloudAfter.config, oldCloud.config);
  await click('Синтез');
  await wait(`document.querySelectorAll('.studio-clip').length===5`);
  assert.ok(received.length >= 6);
  assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
  console.log('PASS: Electron HTTP ASR/chat/WAV/PCM, cancellation and background completion, retained drafts, encrypted profiles, all normalization modes, playback and history.');
  app.quit();
}

server.listen(0, '127.0.0.1', () => {
  process.env.ALIASAI_RULES_URL = `http://127.0.0.1:${server.address().port}/aliasai/normalize`;
  app.once('browser-window-created', (_event, win) => {
    waitForLoad(win).then(() => run(win)).catch(error => { console.error(error); app.exit(1); });
  });
  require(path.join(compiled, 'electron/main.cjs'));
});
app.on('will-quit', () => server.close());

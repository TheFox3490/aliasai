const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdir, writeFile, readFile } = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID, createHash } = require('node:crypto');
const path = require('node:path');
const { LlamaServerEngine, GemmaGenerationError, llamaHttpError, gemmaConfiguration, gemmaPrompt, llamaArguments, gemmaRequest, parseGemmaResponse, verifyLlamaAssets } = require('../dist-electron/electron/llama.cjs');
const { encodeWav } = require('../dist-electron/shared/wav.js');
const root = path.resolve(__dirname, '..');
const manifests = { model: require('../ml/gemma-model-lock.json'), runtime: require('../ml/llama-runtime-lock.json') };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function source() {
  const dir = path.join(root, 'artifacts', `llama-unit-${randomUUID()}`); await mkdir(dir, { recursive: true });
  const audioPath = path.join(dir, 'source.wav'), audio = Buffer.from(encodeWav([new Float32Array(1600).fill(.1)], 16000)); await writeFile(audioPath, audio);
  return { input: { requestId: randomUUID(), audioPath, sha256: sha(audio), threads: 8 }, audio, dir };
}
function platform(children, env = {}) {
  return { verify: async () => manifests, launch(_exe, args) { const child = spawn(process.execPath, [path.join(__dirname, 'fixtures/fake-llama.cjs'), ...args], { windowsHide: true, stdio: 'pipe', env: { ...process.env, ...env } }); children.push(child); return child; } };
}
async function exited(child) { if (child && child.exitCode === null && child.signalCode === null) await once(child, 'exit'); }

test('Gemma preserves the requested quant/context/sampling; Windows JSON is passed as one argv item; only audio and fixed prompt cross HTTP', () => {
  const off = gemmaConfiguration(root, 'gemma4-e4b-no-thinking', 8, 180000), on = gemmaConfiguration(root, 'gemma4-e4b-thinking', 8, 180000);
  assert.equal(off.quantization, 'UD-Q4_K_XL'); assert.equal(off.contextSize, 65536); assert.equal(off.temperature, 1); assert.equal(off.topP, .95); assert.equal(off.topK, 64);
  assert.equal(off.enableThinking, false); assert.equal(on.enableThinking, true); assert.notEqual(JSON.stringify(off), JSON.stringify(on));
  for (const config of [off, on]) { assert.match(config.runtimeLockSha256, /^[a-f0-9]{64}$/); assert.match(config.modelLockSha256, /^[a-f0-9]{64}$/); }
  const args = llamaArguments('C:\\path with spaces', off, 12345, 'private-key');
  assert.equal(args[args.indexOf('--chat-template-kwargs') + 1], '{"enable_thinking":false}');
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1'); assert.equal(args[args.indexOf('-ngl') + 1], '0');
  assert.ok(args.includes('--no-context-shift'));
  assert.ok(!llamaArguments(root, on, 12345, 'key').includes('--chat-template-kwargs'));
  const request = gemmaRequest(off, Buffer.from('audio'));
  assert.deepEqual(request.messages, [{ role: 'user', content: [{ type: 'text', text: gemmaPrompt }, { type: 'input_audio', input_audio: { data: Buffer.from('audio').toString('base64'), format: 'wav' } }] }]);
  assert.equal(request.cache_prompt, false); assert.equal(request.seed, 42);
});

test('context exhaustion is distinguished from other native HTTP failures',()=>{
 for(const body of ['{"error":{"type":"exceed_context_size_error","message":"request too large"}}','request (70000 tokens) exceeds the available context size (65536 tokens)']) {
  const error=llamaHttpError(400,body);assert.ok(error instanceof GemmaGenerationError);assert.equal(error.kind,'context');assert.match(error.message,/переполнен/);assert.match(error.details,/HTTP 400/);
 }
 const other=llamaHttpError(503,'Server unavailable');assert.ok(!(other instanceof GemmaGenerationError));assert.match(other.message,/503/);
});

test('chat preserves typed context failure and reports HTTP/process generation crashes',async()=>{
 const {input}=await source();
 for(const env of [{FAKE_LLAMA_CHAT_ERROR:'context'},{FAKE_LLAMA_CHAT_ERROR:'generation'},{FAKE_LLAMA_EXIT:'1'}]) {
  const children=[],engine=new LlamaServerEngine(root,'gemma4-e4b-no-thinking',platform(children,{FAKE_LLAMA_CHAT:'1',...env}),'cpu');
  try {await assert.rejects(engine.chat({...input,messages:[{role:'system',content:'Тест'},{role:'user',content:'Привет'}]},()=>{}),error=>{
    assert.ok(error instanceof GemmaGenerationError);assert.equal(error.kind,env.FAKE_LLAMA_CHAT_ERROR==='context'?'context':'generation');assert.ok(error.details);return true;
  });} finally {engine.dispose();await exited(children[0]);}
 }
});

test('only a completed final answer is scored; thoughts, truncated answers and tool calls cannot silently become a transcript', () => {
  const response = (content, reason = 'stop') => ({ choices: [{ finish_reason: reason, message: { content, reasoning_content: 'Отдельная мысль' } }] });
  assert.deepEqual(parseGemmaResponse(response('  Текст.  ')), { text: 'Текст.', reasoningCharacters: 15 });
  assert.throws(() => parseGemmaResponse(response('частичный', 'length')), /не завершила/);
  for (const marker of ['<think>мысль</think>', '<|channel>thought', '<channel|>']) assert.throws(() => parseGemmaResponse(response(marker)), /маркеры/);
  const tool = response('текст'); tool.choices[0].message.tool_calls = [{}]; assert.throws(() => parseGemmaResponse(tool), /Некорректная/);
});

test('context exhaustion during decoding differs from hitting the 512-token answer limit',()=>{
 const response=(input,output)=>({choices:[{finish_reason:'length',message:{content:'Частичный ответ'}}],usage:{prompt_tokens:input,completion_tokens:output}});
 assert.throws(()=>parseGemmaResponse(response(65500,36),65536),error=>error instanceof GemmaGenerationError&&error.kind==='context');
 assert.throws(()=>parseGemmaResponse(response(1000,512),65536),/не завершила/);
});

test('native HTTP child is reused warm, thinking is verified and separated, disposal kills only the owned child', async () => {
  const { input, audio } = await source();
  for (const model of ['gemma4-e4b-no-thinking', 'gemma4-e4b-thinking']) {
    const children = [], engine = new LlamaServerEngine(root, model, platform(children));
    try {
      const first = await engine.transcribe(input, () => {}), warm = await engine.transcribe(input, () => {});
      assert.equal(first.text, 'Это расшифровка.'); assert.equal(first.coldModel, true); assert.equal(warm.coldModel, false); assert.equal(warm.modelLoadMs, 0); assert.equal(children.length, 1);
      assert.equal(first.environment.thinkingTemplateVerified, true); assert.equal(first.environment.enableThinking, model.endsWith('-thinking') && !model.includes('-no-'));
      assert.equal(first.environment.reasoningCharacters > 0, model === 'gemma4-e4b-thinking');
      assert.deepEqual(await readFile(input.audioPath), audio);
    } finally { engine.dispose(); await exited(children[0]); }
    await assert.rejects(engine.transcribe(input, () => {}), /остановлен/);
  }
});

test('cancel during asset verification cannot spawn a late process; cancellation also aborts an in-flight HTTP request', async () => {
  const { input } = await source(); let release, entered; const ready = new Promise(resolve => { entered = resolve; }); let launched = false;
  const earlyChildren = [], earlyEngine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', platform(earlyChildren));
  const early = earlyEngine.transcribe(input, () => {}); earlyEngine.dispose();
  await assert.rejects(early, /остановлен/); assert.equal(earlyChildren.length, 0);
  const engine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', { verify: async () => { entered(); return new Promise(resolve => { release = resolve; }); }, launch() { launched = true; throw Error('must not launch'); } });
  const pending = engine.transcribe(input, () => {}); await ready; engine.dispose(); release(manifests);
  await assert.rejects(pending, /остановлен/); assert.equal(launched, false);
  const children = [], httpEngine = new LlamaServerEngine(root, 'gemma4-e4b-thinking', platform(children, { FAKE_LLAMA_STALL: '1' }));
  let recognizing; const waiting = new Promise(resolve => { recognizing = resolve; });
  const request = httpEngine.transcribe(input, phase => { if (phase === 'recognizing') recognizing(); });
  await waiting; httpEngine.dispose(); await assert.rejects(request, /остановлен/); await exited(children[0]);
});

test('asset corruption and source SHA failure are rejected before launch', async () => {
  const { input, dir } = await source(); const children = [], engine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', platform(children));
  await assert.rejects(engine.transcribe({ ...input, sha256: 'bad' }, () => {}), /Контрольная сумма/); assert.equal(children.length, 0); engine.dispose();
  await mkdir(path.join(dir, 'ml')); await mkdir(path.join(dir, '.models/gemma-4-e4b-qat'), { recursive: true });
  const model = structuredClone(manifests.model);
  for (const name of Object.keys(model.files)) { model.files[name] = { bytes: 3, sha256: sha('abc') }; await writeFile(path.join(dir, '.models/gemma-4-e4b-qat', name), 'xyz'); }
  await writeFile(path.join(dir, 'ml/gemma-model-lock.json'), JSON.stringify(model)); await writeFile(path.join(dir, 'ml/llama-runtime-lock.json'), JSON.stringify(manifests.runtime));
  await assert.rejects(verifyLlamaAssets(dir, new AbortController().signal), /Контрольная сумма/);
});

test('dialogue API accepts multi-turn text/audio history on a dedicated engine; research API cannot accidentally enter chat', async () => {
  const { input } = await source(), children = [];
  const engine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', platform(children, { FAKE_LLAMA_CHAT: '1' }), 'cpu');
  const messages = [{ role: 'system', content: 'Свободный разговор' }, { role: 'user', content: 'Меня зовут Анна.' }, { role: 'assistant', content: 'Привет!' },
    { role: 'user', content: [{ type: 'input_audio', input_audio: { data: Buffer.from('audio').toString('base64'), format: 'wav' } }] }];
  try {
    await assert.rejects(engine.transcribe(input, () => {}), /отдельный API/);
    const result = await engine.chat({ ...input, messages }, () => {});
    assert.match(result.text, /Анна/); assert.equal(result.environment.promptVersion, 'custom-dialogue');
    assert.match(result.environment.systemPromptSha256, /^[a-f0-9]{64}$/);
    assert.equal(result.environment.effectiveRequestSettings.maxTokens, 512);
    assert.equal(children.length, 1);
  } finally { engine.dispose(); await exited(children[0]); }
  const research = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', platform([]));
  await assert.rejects(research.chat({ ...input, messages }, () => {}), /транскрипции/); research.dispose();
});

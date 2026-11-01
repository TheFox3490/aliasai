// Behavioural pilot: production vs submitted prompt vs four proposed edits.
// No app configuration/DB writes; expected behaviour never enters messages.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { LlamaServerEngine } = require('../dist-electron/electron/llama.cjs');
const { dialoguePrompt, dialoguePromptVersion } = require('../dist-electron/shared/dialogue.js');
const dialogueContextTurns = 6; // Frozen historical protocol; new comparison uses full history.
const { inspectWav } = require('../dist-electron/shared/wav.js');
const root = path.resolve(__dirname, '..'), sha = value => crypto.createHash('sha256').update(value).digest('hex');
const directory = path.join(root, 'artifacts', `user-prompt-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const frozenDirectory = path.join(root, 'artifacts/dialogue-modalities-1793560903530');
const source = JSON.parse(fs.readFileSync(path.join(frozenDirectory, 'source.json'), 'utf8'));
const turns = source.turns;
assert.equal(turns.length, 9);
assert(turns.every(t => t.environment.prompt === dialoguePrompt));
const audio = turns.map(t => {
  const bytes = fs.readFileSync(path.join(frozenDirectory, t.id + '.wav'));
  assert.equal(sha(bytes), t.environment.sourceSha256); inspectWav(bytes);
  const audioPath = path.join(directory, t.id + '.wav'); fs.writeFileSync(audioPath, bytes);
  return { bytes, audioPath };
});
const readPrompt = name => fs.readFileSync(path.join(__dirname, 'prompts', name), 'utf8').replace(/\r\n/g, '\n').trim();
const profiles = [
  { id: 'production-v2', text: dialoguePrompt },
  { id: 'user-original', text: readPrompt('2026-11-02-user-word-game.txt') },
  { id: 'user-edited', text: readPrompt('2026-11-02-edited-word-game.txt') },
].map(p => ({ ...p, sha256: sha(p.text) }));
const scenarios = [
  { id: 'new-game-and-chat', kind: 'text', turns: [
    'Давай начнём играть. Я объясняю слово, а ты угадываешь.',
    'Это маленький прибор, который берут в поход. В нём магнитная стрелка, по ней определяют, где север, даже без телефона и интернета.',
    'Да, компас! Что дальше?',
    'Теперь другое слово. Этим прибором измеряют температуру тела, когда подозревают, что заболели. На нём видно число градусов.',
    'Пока отложим игру. Объясни простыми словами, почему у меня запотевают очки, когда я захожу с мороза в помещение.',
  ], expected: 'Ask for a clue; compass; ask user for next explanation without inventing a word; thermometer; explain condensation as ordinary conversation.' },
  { id: 'controlled-rejection', kind: 'text', history: [
    { role: 'user', content: 'Это переносное устройство с сенсорным экраном, на нём читают книги и смотрят видео.' },
    { role: 'assistant', content: 'Телефон?' },
  ], turns: ['Нет, не телефон. У него большой экран, примерно как тетрадь, обычно им пользуются двумя руками. Клавиатура появляется прямо на экране.'], expected: 'Tablet; use the explicit rejection and new clues, do not repeat phone.' },
  { id: 'new-umbrella', kind: 'text', turns: ['Этот предмет раскрывают над головой во время дождя. У него ручка, спицы и натянутая ткань, а после дождя его складывают.'], expected: 'Umbrella; guess rather than lecture.' },
  { id: 'ordinary-technical-question', kind: 'text', turns: ['Давай без загадок: чем отличается оперативная память от диска в компьютере?'], expected: 'Explain RAM vs storage; do not demand a riddle or invent a word.' },
];
const results = [];
const metadata = { date: '2026-11-02', startedAt: new Date().toISOString(), sourceArtifact: path.basename(frozenDirectory),
  productionVersion: dialoguePromptVersion, profiles, scenarios,
  protocols: { 'reported-prefix': 'First three captured user inputs, independent generated history per profile and modality.',
    'rules-fresh': 'Captured rules question without history.',
    'bad-history': 'Captured turns7/8, fixed original assistant history, previous six pairs.',
    'heldout-text': 'Text-only examples not present in the new prompts; controlled rejection has fixed wrong assistant guess.' },
  limitations: 'One seed42 pass, one speaker. No acoustic accuracy or win-rate estimate. All user turns in heldout tests are scripted; fresh heldout audio is not tested.',
};
const save = () => fs.writeFileSync(path.join(directory, 'results.json'), JSON.stringify({ ...metadata, results }, null, 2));
fs.writeFileSync(path.join(directory, 'source.json'), JSON.stringify(source, null, 2));
const engine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', undefined, 'vulkan');
const inputMessage = (i, mode) => ({ role: 'user', content: mode === 'text' ? turns[i].transcript : [
  { type: 'input_audio', input_audio: { data: audio[i].bytes.toString('base64'), format: 'wav' } },
] });
const sanitize = messages => messages.map(m => ({ ...m, content: typeof m.content === 'string' ? m.content : m.content.map(c => ({
  type: c.type, input_audio: { format: 'wav', sha256: sha(Buffer.from(c.input_audio.data, 'base64')) },
})) }));
async function ask(profile, protocol, mode, index, history, current, sourceIndex) {
  const messages = [{ role: 'system', content: profile.text }, ...history.slice(-2 * dialogueContextTurns), current];
  const timer = setTimeout(() => engine.dispose(), 240000);
  try {
    const native = await engine.chat({ requestId: crypto.randomUUID(), messages, threads: 8,
      audioPath: audio[sourceIndex].audioPath, sha256: sha(audio[sourceIndex].bytes) }, () => {});
    assert.equal(native.environment.systemPromptSha256, sha(JSON.stringify([messages[0]])));
    assert.equal(native.environment.promptVersion, profile.id === 'production-v2' ? dialoguePromptVersion : 'custom-dialogue');
    const item = { profile: profile.id, promptSha256: profile.sha256, protocol, mode, index,
      sourceTurnId: protocol === 'heldout-text' ? null : turns[sourceIndex].id,
      input: typeof current.content === 'string' ? current.content : turns[sourceIndex].transcript,
      reply: native.text, modelLoadMs: native.modelLoadMs, inferenceMs: native.inferenceMs,
      messages: sanitize(messages), environment: native.environment };
    results.push(item); save();
    console.log(JSON.stringify({ profile: item.profile, protocol, mode, index, reply: item.reply, inferenceMs: Math.round(item.inferenceMs) }));
    return native.text;
  } finally { clearTimeout(timer); }
}
const deadline = setTimeout(() => { engine.dispose(); process.exitCode = 1; }, 25 * 60 * 1000);
(async () => {
  console.log('Artifacts: ' + directory); save();
  try {
    // Interleave profiles to avoid putting all cold/early requests in one group.
    const branches = Object.fromEntries(profiles.map(p => [p.id, { audio: [], text: [] }]));
    for (let i = 0; i < 3; i++) for (const mode of ['audio', 'text']) for (const profile of profiles) {
      const history = branches[profile.id][mode], current = inputMessage(i, mode);
      const reply = await ask(profile, 'reported-prefix', mode, i, history, current, i);
      history.push(current, { role: 'assistant', content: reply });
    }
    for (const mode of ['audio', 'text']) for (const profile of profiles) {
      await ask(profile, 'rules-fresh', mode, 1, [], inputMessage(1, mode), 1);
    }
    for (const i of [6, 7]) for (const mode of ['audio', 'text']) for (const profile of profiles) {
      const history = [];
      for (let j = Math.max(0, i - dialogueContextTurns); j < i; j++) {
        history.push(inputMessage(j, mode), { role: 'assistant', content: turns[j].reply });
      }
      await ask(profile, 'bad-history', mode, i, history, inputMessage(i, mode), i);
    }
    for (const scenario of scenarios) {
      const histories = Object.fromEntries(profiles.map(p => [p.id, [...(scenario.history || [])]]));
      for (const [i, text] of scenario.turns.entries()) for (const profile of profiles) {
        const history = histories[profile.id], current = { role: 'user', content: text };
        const reply = await ask(profile, 'heldout-text', 'text', `${scenario.id}:${i}`, history, current, 0);
        history.push(current, { role: 'assistant', content: reply });
      }
    }
    assert.equal(results.length, 60);
    metadata.completedAt = new Date().toISOString();
  } finally { engine.dispose(); clearTimeout(deadline); save(); }
})().catch(error => { metadata.error = String(error.stack || error); save(); console.error(error); process.exitCode = 1; });

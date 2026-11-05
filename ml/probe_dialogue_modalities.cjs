// Replay a captured dialogue without writing to the application database.
// Keep observed assistant history fixed to isolate modality; then regenerate
// each branch's history to check how errors propagate during a conversation.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { LlamaServerEngine } = require('../dist-electron/electron/llama.cjs');
const { dialoguePrompt, dialoguePromptVersion } = require('../dist-electron/shared/dialogue.js');
const dialogueContextTurns = 6; // Frozen historical protocol.
const { inspectWav } = require('../dist-electron/shared/wav.js');
const root = path.resolve(__dirname, '..');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const dialogueId = process.argv[2];
if (!dialogueId) throw Error('Usage: node ml/probe_dialogue_modalities.cjs <dialogue-id>');
const directory = path.join(root, 'artifacts', `dialogue-modalities-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const profile = path.join(process.env.APPDATA, 'aliasai');
const database = process.env.ALIASAI_DIALOGUES_DB ?? path.join(profile, 'dialogues.sqlite');
const db = new DatabaseSync(database, { readOnly: true });
let dialogue, turns;
try {
  const row = db.prepare('SELECT * FROM dialogues WHERE id=?').get(dialogueId);
  assert(row, 'Dialogue not found');
  dialogue = { id: row.id, createdAt: row.created_at, config: JSON.parse(row.config) };
  turns = db.prepare('SELECT data FROM turns WHERE dialogue_id=? ORDER BY rowid').all(dialogueId).map(row => JSON.parse(row.data));
} finally { db.close(); }
assert(turns.length > 1 && turns.every(t => t.status === 'completed'));
assert.equal(dialogue.config.backend ?? turns[0].environment.gemma?.dialogueBackend, 'vulkan');
assert.equal(dialogue.config.threads ?? turns[0].environment.gemma?.effectiveSettings?.n_threads ?? 8, 8);
const audio = turns.map(turn => {
  assert(/^[a-zA-Z0-9._-]+$/.test(turn.audioId));
  assert.equal(turn.environment.prompt, dialoguePrompt);
  assert.equal(turn.environment.promptVersion, dialoguePromptVersion);
  assert(turn.transcript.trim(), 'Missing ASR text');
  const bytes = fs.readFileSync(path.join(profile, 'dialogue-audio', turn.audioId + '.wav'));
  inspectWav(bytes);
  assert.equal(sha(bytes), turn.environment.sourceSha256);
  const audioPath = path.join(directory, turn.id + '.wav');
  fs.writeFileSync(audioPath, bytes);
  return { bytes, audioPath };
});
fs.writeFileSync(path.join(directory, 'source.json'), JSON.stringify({ dialogue, turns }, null, 2));
const results = [];
const metadata = {
  createdAt: new Date().toISOString(), dialogueId, promptVersion: dialoguePromptVersion,
  prompt: dialoguePrompt, promptSha256: sha(dialoguePrompt), contextPairs: dialogueContextTurns,
  asrSource: 'Frozen stored GigaAM transcript; ASR is not rerun and text is not manually corrected.',
  protocols: {
    fixed: 'Observed assistant replies, previous six pairs, input modality changed for all user messages.',
    fresh: 'Rules question alone, without previous messages.',
    regenerated: 'Same user messages; assistant replies from each experimental branch, previous six pairs.',
  },
  limitations: 'Single seed42 pass, captured speaker/room; not an accuracy estimate. Vulkan replay may vary.',
};
const save = () => fs.writeFileSync(path.join(directory, 'results.json'), JSON.stringify({ ...metadata, results }, null, 2));
const engine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', undefined, 'vulkan');
const userMessage = (index, mode) => ({ role: 'user', content: mode === 'text' ? turns[index].transcript : [
  { type: 'input_audio', input_audio: { data: audio[index].bytes.toString('base64'), format: 'wav' } },
] });
function sanitize(messages) {
  return messages.map(m => ({ ...m, content: typeof m.content === 'string' ? m.content : m.content.map(c => ({
    type: c.type, input_audio: { format: 'wav', sha256: sha(Buffer.from(c.input_audio.data, 'base64')) },
  })) }));
}
async function ask(protocol, mode, index, history) {
  const messages = [{ role: 'system', content: dialoguePrompt }, ...history.slice(-2 * dialogueContextTurns), userMessage(index, mode)];
  const timer = setTimeout(() => engine.dispose(), 240000);
  try {
    const result = await engine.chat({ requestId: crypto.randomUUID(), audioPath: audio[index].audioPath,
      sha256: sha(audio[index].bytes), threads: 8, messages }, () => {});
    assert.equal(result.environment.promptVersion, dialoguePromptVersion);
    assert.equal(result.environment.systemPromptSha256, turns[index].environment.gemma.systemPromptSha256);
    const item = { protocol, mode, turn: index + 1, sourceTurnId: turns[index].id,
      input: turns[index].transcript, observedReply: turns[index].reply, reply: result.text,
      matchesObserved: result.text === turns[index].reply, modelLoadMs: result.modelLoadMs,
      inferenceMs: result.inferenceMs, messages: sanitize(messages), environment: result.environment };
    results.push(item); save();
    console.log(JSON.stringify({ protocol, mode, turn: item.turn, reply: item.reply,
      matchesObserved: item.matchesObserved, inferenceMs: Math.round(item.inferenceMs) }));
    return result.text;
  } finally { clearTimeout(timer); }
}
const deadline = setTimeout(() => { engine.dispose(); process.exitCode = 1; }, 20 * 60 * 1000);
(async () => {
  save(); console.log('Artifacts: ' + directory);
  try {
    for (let i = 0; i < turns.length; i++) {
      for (const mode of ['audio', 'text']) {
        const history = [];
        for (let j = Math.max(0, i - dialogueContextTurns); j < i; j++) {
          history.push(userMessage(j, mode), { role: 'assistant', content: turns[j].reply });
        }
        assert.deepEqual(turns[i].environment.contextTurnIds, turns.slice(Math.max(0, i - dialogueContextTurns), i).map(t => t.id));
        await ask('fixed', mode, i, history);
      }
    }
    for (const mode of ['audio', 'text']) await ask('fresh', mode, 1, []);
    const branches = { audio: [], text: [] };
    for (let i = 0; i < turns.length; i++) {
      for (const mode of ['audio', 'text']) {
        const reply = await ask('regenerated', mode, i, branches[mode]);
        branches[mode].push(userMessage(i, mode), { role: 'assistant', content: reply });
      }
    }
    metadata.completedAt = new Date().toISOString();
  } finally { clearTimeout(deadline); engine.dispose(); save(); }
})().catch(error => { metadata.error = String(error.stack || error); save(); console.error(error); process.exitCode = 1; });

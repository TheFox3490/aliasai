// Export reviewed inputs/replies without WAV data or duplicated runtime manifests.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const directory = path.resolve(process.argv[2] || '');
const raw = JSON.parse(fs.readFileSync(path.join(directory, 'results.json'), 'utf8'));
const source = JSON.parse(fs.readFileSync(path.join(directory, 'source.json'), 'utf8'));
assert(raw.completedAt && !raw.error, 'Probe must finish successfully');
const count = source.turns.length;
assert.equal(raw.results.length, count * 4 + 2);
const reference = source.turns[0].environment.gemma;
for (const result of raw.results) {
  const env = result.environment;
  for (const key of ['modelRevision', 'modelLockSha256', 'runtimeLockSha256', 'templateSha256', 'systemPromptSha256']) {
    assert.equal(env[key], reference[key], key);
  }
  assert.deepEqual(env.effectiveRequestSettings, reference.effectiveRequestSettings);
  assert.equal(env.finishReason, 'stop');
  assert.equal(env.enableThinking, false);
  assert.equal(env.dialogueBackend, 'vulkan');
  const users = result.messages.filter(m => m.role === 'user');
  for (const message of users) assert.equal(typeof message.content === 'string', result.mode === 'text');
  if (result.protocol !== 'fresh') {
    const prior = source.turns.slice(Math.max(0, result.turn - 1 - raw.contextPairs), result.turn - 1);
    assert.equal(users.length, prior.length + 1);
    const assistants = result.messages.filter(m => m.role === 'assistant');
    assert.equal(assistants.length, prior.length);
    if (result.protocol === 'fixed') assert.deepEqual(assistants.map(m => m.content), prior.map(t => t.reply));
    for (const [i, turn] of [...prior, source.turns[result.turn - 1]].entries()) {
      if (result.mode === 'text') assert.equal(users[i].content, turn.transcript);
      else assert.equal(users[i].content[0].input_audio.sha256, turn.environment.sourceSha256);
    }
  }
}
const first = raw.results[0].environment;
const summary = {
  date: '2026-11-01', artifact: path.basename(directory), dialogueId: raw.dialogueId,
  createdAt: raw.createdAt, completedAt: raw.completedAt,
  model: { repository: first.modelRepository, revision: first.modelRevision, modelLockSha256: first.modelLockSha256,
    runtime: first.runtimeVersion, runtimeLockSha256: first.runtimeLockSha256, templateSha256: first.templateSha256 },
  config: source.dialogue.config, parameters: first.effectiveRequestSettings,
  promptVersion: raw.promptVersion, prompt: raw.prompt, promptSha256: raw.promptSha256,
  contextPairs: raw.contextPairs, protocols: raw.protocols, asrSource: raw.asrSource, limitations: raw.limitations,
  counts: { total: raw.results.length, audio: raw.results.filter(r => r.mode === 'audio').length,
    text: raw.results.filter(r => r.mode === 'text').length },
  sources: source.turns.map((t, i) => ({ turn: i + 1, id: t.id, durationSeconds: t.durationSeconds,
    audioSha256: t.environment.sourceSha256, transcript: t.transcript, observedReply: t.reply })),
  results: raw.results.map(r => ({ protocol: r.protocol, mode: r.mode, turn: r.turn,
    input: r.input, reply: r.reply, matchesObserved: r.matchesObserved,
    modelLoadMs: r.modelLoadMs, inferenceMs: r.inferenceMs,
    contextMessages: r.messages.length, usage: r.environment.usage,
    serverTimings: r.environment.serverTimings })),
};
const output = path.join(root, 'docs/research/2026-11-01-dialogue-modalities.json');
fs.writeFileSync(output, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ output, counts: summary.counts }));

// Verify native run conditions and export all replies without duplicated manifests.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const directory = path.resolve(process.argv[2] || '');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const median = values => { const a = [...values].sort((x, y) => x - y); return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2; };
const raw = JSON.parse(fs.readFileSync(path.join(directory, 'results.json'), 'utf8'));
const source = JSON.parse(fs.readFileSync(path.join(directory, 'source.json'), 'utf8'));
assert(raw.completedAt && !raw.error, 'Incomplete native run'); assert.equal(raw.results.length, 60);
const reference = source.turns[0].environment.gemma;
for (const profile of raw.profiles) {
  assert.equal(sha(profile.text), profile.sha256);
  assert.equal(raw.results.filter(r => r.profile === profile.id).length, 20);
}
for (const result of raw.results) {
  const profile = raw.profiles.find(p => p.id === result.profile), env = result.environment;
  assert.equal(result.messages[0].content, profile.text);
  assert.equal(result.promptSha256, profile.sha256);
  assert.equal(env.systemPromptSha256, sha(JSON.stringify([result.messages[0]])));
  for (const key of ['modelRevision', 'modelLockSha256', 'runtimeLockSha256', 'templateSha256']) assert.equal(env[key], reference[key], key);
  assert.deepEqual(env.effectiveRequestSettings, reference.effectiveRequestSettings);
  assert.equal(env.enableThinking, false); assert.equal(env.dialogueBackend, 'vulkan'); assert.equal(env.finishReason, 'stop');
  const users = result.messages.filter(m => m.role === 'user');
  const assistants = result.messages.filter(m => m.role === 'assistant').map(m => m.content);
  for (const message of users) assert.equal(typeof message.content === 'string', result.mode === 'text');
  if (result.protocol === 'heldout-text') {
    const split = result.index.lastIndexOf(':'), id = result.index.slice(0, split), index = Number(result.index.slice(split + 1));
    const scenario = raw.scenarios.find(s => s.id === id);
    assert.equal(users.at(-1).content, scenario.turns[index]);
    const branch = raw.results.filter(r => r.profile === result.profile && r.protocol === 'heldout-text'
      && r.index.startsWith(id + ':') && Number(r.index.slice(r.index.lastIndexOf(':') + 1)) < index);
    assert.deepEqual(assistants, [...(scenario.history || []).filter(m => m.role === 'assistant').map(m => m.content), ...branch.map(r => r.reply)]);
  } else {
    const i = Number(result.index), previous = result.protocol === 'rules-fresh' ? [] : source.turns.slice(Math.max(0, i - 6), i);
    const expected = [...previous, source.turns[i]];
    assert.equal(users.length, expected.length);
    for (const [index, turn] of expected.entries()) {
      if (result.mode === 'text') assert.equal(users[index].content, turn.transcript);
      else assert.equal(users[index].content[0].input_audio.sha256, turn.environment.sourceSha256);
    }
    if (result.protocol === 'bad-history') assert.deepEqual(result.messages.filter(m => m.role === 'assistant').map(m => m.content), previous.map(t => t.reply));
    if (result.protocol === 'rules-fresh') assert.deepEqual(assistants, []);
    if (result.protocol === 'reported-prefix') assert.deepEqual(assistants, raw.results
      .filter(r => r.profile === result.profile && r.protocol === result.protocol && r.mode === result.mode && r.index < i).map(r => r.reply));
  }
}
const summary = {
  date: raw.date, artifact: path.basename(directory), sourceArtifact: raw.sourceArtifact,
  startedAt: raw.startedAt, completedAt: raw.completedAt, profiles: raw.profiles,
  productionVersion: raw.productionVersion, protocols: raw.protocols, scenarios: raw.scenarios, limitations: raw.limitations,
  model: { repository: reference.modelRepository, revision: reference.modelRevision, modelLockSha256: reference.modelLockSha256,
    runtime: reference.runtimeVersion, runtimeLockSha256: reference.runtimeLockSha256, templateSha256: reference.templateSha256 },
  parameters: reference.effectiveRequestSettings, backend: 'Vulkan0 language + Vulkan0 mmproj', context: 65536,
  counts: { total: raw.results.length, audio: raw.results.filter(r => r.mode === 'audio').length, text: raw.results.filter(r => r.mode === 'text').length },
  descriptive: raw.profiles.map(p => { const rows = raw.results.filter(r => r.profile === p.id); return {
    profile: p.id, requests: rows.length, medianInferenceMs: median(rows.map(r => r.inferenceMs)),
    medianReplyCharacters: median(rows.map(r => r.reply.length)),
  }; }),
  sources: source.turns.map((t, i) => ({ index: i, id: t.id, transcript: t.transcript, observedReply: t.reply, audioSha256: t.environment.sourceSha256 })),
  results: raw.results.map(r => ({ profile: r.profile, protocol: r.protocol, mode: r.mode, index: r.index,
    input: r.input, reply: r.reply, modelLoadMs: r.modelLoadMs, inferenceMs: r.inferenceMs,
    contextMessages: r.messages.length, usage: r.environment.usage, serverTimings: r.environment.serverTimings })),
};
const output = path.join(root, 'docs/research/2026-11-02-user-prompt.json');
fs.writeFileSync(output, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ output, counts: summary.counts, profiles: raw.profiles.map(p => ({ id: p.id, sha256: p.sha256 })) }));

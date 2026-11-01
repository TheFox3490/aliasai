const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const { audioEncoderPlacement, assertComparableConfig } = require('./gemma_audio_probe_common.cjs');
const { scoreText, summarize, normalize, profileRules } = require(path.join(root, 'dist-electron/shared/evaluation.js'));
const fixtureFile = fs.readFileSync(path.join(root, 'artifacts/gemma-vulkan-audio-path.txt'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const hash = sha(fs.readFileSync(fixtureFile));
assert.equal(profileRules[fixture.profile], fixture.rules);
function score(source, text) {
  const result = scoreText({ referenceStatus: 'verified', referenceText: source.reference }, text, fixture.profile);
  if (!result.score) throw Error(result.reason);
  return result.score;
}
function metrics(items) { return summarize({ items }); }
function errors(s) { return s.substitutions + s.deletions + s.insertions; }
function median(values) {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  return n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null;
}
const baselineItems = fixture.items.map(s => ({ status: 'completed', score: score(s, s.cpuText), totalMs: s.cpuTotalMs, coldModel: s.cpuCold }));
const baseline = metrics(baselineItems);
if (fixture.baselineReportId === '187c45a2-2e3c-463c-9b01-8e2c6ca9375c') {
  assert.equal(baseline.words.reference, 634); assert.equal(baseline.characters.reference, 3009);
  assert.equal(errors(baseline.words), 33); assert.equal(errors(baseline.characters), 46);
}
const sessions = [...new Set(fixture.items.map(s => s.sessionId))];
const perSession = items => Object.fromEntries(sessions.map(id => [id, metrics(items.filter((_, i) => fixture.items[i].sessionId === id))]));
const output = { schema: 'aliasai-gemma4-vulkan-audio-v1',
  date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Saratov', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Number(path.basename(fixture.directory).split('-').at(-1))),
  baselineReportId: fixture.baselineReportId, profile: fixture.profile, rules: fixture.rules,
  baseline: { config: fixture.baselineConfig, metrics: baseline, sessions: perSession(baselineItems) },
  runs: [], controls: [], incomplete: [],
  sources: fixture.items.map(s => ({ index: s.index, sourceId: s.id, sourceSha256: s.sha256, durationSeconds: s.durationSeconds,
    word: s.word, sessionId: s.sessionId, reference: s.reference, referenceRevision: s.referenceRevision, cpuText: s.cpuText })) };
for (const file of fs.readdirSync(fixture.directory).filter(n => n.startsWith('audio-') && n.endsWith('.json')).sort()) {
  const run = JSON.parse(fs.readFileSync(path.join(fixture.directory, file), 'utf8'));
  assert.equal(run.fixtureSha256, hash);
  assertComparableConfig(run.config, fixture.baselineConfig);
  if (run.phase !== 'finished') { output.incomplete.push({ file, profile: run.profile, phase: run.phase, error: run.error ?? null }); continue; }
  for (const item of run.items) {
    assert.equal(item.status, 'succeeded'); assert.equal(item.sourceSha256, fixture.items[item.index].sha256);
    assert.equal(item.environment.serverTimings.cache_n, 0); assert.equal(item.environment.finishReason, 'stop');
    assert.equal(item.environment.reasoningCharacters, 0);
  }
  const encoder = audioEncoderPlacement(fs.readFileSync(path.join(fixture.directory, file.replace(/\.json$/, '.server.log')), 'utf8'), run.profile);
  if (run.items.length !== 20 || run.items.some((item, i) => item.index !== i)) {
    output.controls.push({ file, profile: run.profile, config: run.config, items: run.items.map(item => ({ index: item.index,
      text: item.text, totalMs: item.totalMs, inferenceMs: item.inferenceMs, coldModel: item.coldModel,
      sameCpuText: item.text === fixture.items[item.index].cpuText })) }); continue;
  }
  if (output.runs.some(r => r.profile === run.profile)) throw Error('Multiple full runs for one profile');
  const items = run.items.map(item => ({ ...item, score: score(fixture.items[item.index], item.text), status: 'completed' }));
  const changes = { improved: 0, worsened: 0, equal: 0, sameRawText: 0, sameNormalizedText: 0 };
  const paired = [];
  for (let i = 0; i < items.length; i++) {
    const delta = errors(items[i].score.words) - errors(baselineItems[i].score.words);
    changes[delta < 0 ? 'improved' : delta > 0 ? 'worsened' : 'equal']++;
    changes.sameRawText += Number(items[i].text === fixture.items[i].cpuText);
    changes.sameNormalizedText += Number(normalize(items[i].text, fixture.profile) === normalize(fixture.items[i].cpuText, fixture.profile));
    if (!items[i].coldModel && !fixture.items[i].cpuCold) paired.push(fixture.items[i].cpuTotalMs / items[i].totalMs);
  }
  output.runs.push({ file, profile: run.profile, config: run.config, layerOffload: run.layerOffload, audioEncoderPlacement: encoder,
    metrics: metrics(items), sessions: perSession(items), changes, pairedMedianSpeedup: median(paired),
    items: items.map(i => ({ index: i.index, sourceId: i.sourceId, text: i.text, score: i.score,
      totalMs: i.totalMs, inferenceMs: i.inferenceMs, modelLoadMs: i.modelLoadMs, coldModel: i.coldModel,
      serverTimings: i.environment.serverTimings, usage: i.environment.usage })) });
}
fs.writeFileSync(path.join(fixture.directory, 'summary.json'), JSON.stringify(output, null, 2));
const review = fixture.items.map((s, i) => [`${i}. ${s.word} / ${s.sessionId}`, `REF: ${s.reference}`, `CPU: ${s.cpuText}`,
  ...output.runs.map(run => `${run.profile}: ${run.items[i].text} [word errors ${errors(run.items[i].score.words)} vs CPU ${errors(baselineItems[i].score.words)}]`)].join('\n')).join('\n\n');
fs.writeFileSync(path.join(fixture.directory, 'review.txt'), review);
console.info(JSON.stringify({ baseline: { wer: baseline.wer, cer: baseline.cer, warm: baseline.warm },
  runs: output.runs.map(run => ({ profile: run.profile, metrics: run.metrics, changes: run.changes, pairedMedianSpeedup: run.pairedMedianSpeedup })),
  controls: output.controls.map(c => ({ profile: c.profile, items: c.items })), incomplete: output.incomplete }, null, 2));
const exportIndex = process.argv.indexOf('--export');
if (exportIndex >= 0) {
  if (!output.runs.some(r => r.profile === 'vulkan-cpu-audio')) throw Error('Full primary Vulkan audio run is required');
  output.resources = {};
  for (const [profile, name] of [['vulkan-cpu-audio', 'gemma-audio-vulkan-cpu-encoder'],
      ['vulkan-gpu-audio', 'gemma-audio-vulkan-gpu-encoder'], ['cpu', 'gemma-audio-cpu-control']]) {
    const file = path.join(root, 'artifacts', name + '.guard.json');
    if (!fs.existsSync(file)) continue;
    const guard = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (guard.reason !== null || guard.childExitCode !== 0) throw Error('Experiment controller did not finish normally: ' + profile);
    output.resources[profile] = { peakTreeRssGiB: guard.peakTreeRssBytes / 1024 ** 3,
      minimumAvailableRamGiB: guard.minimumAvailableRamBytes / 1024 ** 3, elapsedSeconds: guard.elapsedSeconds };
  }
  try {
    output.hardware = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[pscustomobject]@{ CPU = (Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name); InstalledRamBytes = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory; GPU = @(Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion) } | ConvertTo-Json -Compress'],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }));
  } catch { output.hardware = { note: 'Hardware query unavailable; device confirmed by runtime log' }; }
  fs.writeFileSync(path.resolve(process.argv[exportIndex + 1]), JSON.stringify(output, null, 2) + '\n');
}

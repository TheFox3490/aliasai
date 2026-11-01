// Freeze an existing evaluation and WAV copies. All application SQLite access is read-only.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const pointer = path.join(root, 'artifacts/gemma-vulkan-audio-path.txt');
const app = path.join(process.env.APPDATA, 'aliasai');
const db = new DatabaseSync(path.join(app, 'catalog.sqlite'), { readOnly: true });
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function snapshot() {
  const result = {};
  for (const table of ['recordings', 'recording_sessions', 'asr_runs', 'evaluations']) {
    result[table] = db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  }
  result.files = result.recordings.map(r => ({ id: r.id,
    wav: sha(fs.readFileSync(path.join(app, 'recordings', r.wav_filename))),
    json: sha(fs.readFileSync(path.join(app, 'recordings', r.id + '.json'))) }));
  return result;
}
try {
  const state = snapshot();
  if (process.argv.includes('--audit-after')) {
    const directory = path.dirname(fs.readFileSync(pointer, 'utf8'));
    const before = JSON.parse(fs.readFileSync(path.join(directory, 'userdata-before.json'), 'utf8'));
    // SQLite rows have a null prototype; the saved JSON has ordinary objects.
    // Compare their serialized contents, including every stored field and file digest.
    assert.equal(sha(JSON.stringify(state)), sha(JSON.stringify(before)), 'Application data/WAV/JSON contents changed during the isolated probe');
    fs.writeFileSync(path.join(directory, 'userdata-after.json'), JSON.stringify(state));
    console.info(JSON.stringify({ unchanged: true, records: state.recordings.length,
      sessions: state.recording_sessions.length, runs: state.asr_runs.length, reports: state.evaluations.length }));
  } else {
    const reportId = process.argv[2] ?? '187c45a2-2e3c-463c-9b01-8e2c6ca9375c';
    const row = db.prepare('SELECT report_json FROM evaluations WHERE id=?').get(reportId);
    if (!row) throw Error('Evaluation not found');
    const baseline = JSON.parse(row.report_json);
    if (baseline.status !== 'completed' || baseline.profile !== 'ru-basic-v1' || baseline.items.length !== 20
        || baseline.config.model !== 'gemma4-e4b-no-thinking') throw Error('Expected the completed 20-WAV no-thinking baseline');
    const directory = path.join(root, 'artifacts', 'gemma-vulkan-audio-' + Date.now());
    fs.mkdirSync(path.join(directory, 'sources'), { recursive: true });
    const items = baseline.items.map((item, index) => {
      const s = item.source;
      if (path.basename(s.id) !== s.id || item.status !== 'completed' || s.referenceStatus !== 'verified') throw Error('Invalid baseline item');
      const bytes = fs.readFileSync(s.wavPath);
      if (sha(bytes) !== s.sha256) throw Error('Source WAV changed');
      const audioPath = path.join(directory, 'sources', s.id + '.wav');
      fs.writeFileSync(audioPath, bytes);
      return { index, id: s.id, audioPath, sha256: s.sha256, durationSeconds: s.durationSeconds,
        word: s.word, sessionId: s.sessionId, reference: s.referenceText, referenceRevision: s.revision,
        cpuText: item.hypothesis, cpuTotalMs: item.totalMs, cpuCold: item.coldModel };
    });
    const file = path.join(directory, 'fixture.json');
    fs.writeFileSync(file, JSON.stringify({ directory, baselineReportId: reportId,
      baselineConfig: baseline.config, profile: baseline.profile, rules: baseline.rules, items }, null, 2));
    fs.writeFileSync(path.join(directory, 'userdata-before.json'), JSON.stringify(state));
    fs.writeFileSync(pointer, file);
    console.info(JSON.stringify({ file, items: items.length, records: state.recordings.length,
      runs: state.asr_runs.length, reports: state.evaluations.length }));
  }
} finally {
  db.close();
}

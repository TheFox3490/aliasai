// Freeze copies from an existing evaluation; the application database is read-only.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '../..');
const reportId = process.argv[2] ?? '187c45a2-2e3c-463c-9b01-8e2c6ca9375c';
const db = new DatabaseSync(path.join(process.env.APPDATA, 'aliasai/catalog.sqlite'), { readOnly: true });
let report;
try {
  const row = db.prepare('SELECT report_json FROM evaluations WHERE id=?').get(reportId);
  if (!row) throw Error('Evaluation does not exist: ' + reportId);
  report = JSON.parse(row.report_json);
} finally {
  db.close();
}
const dir = path.join(root, 'artifacts', 'openvino-probe-' + Date.now());
fs.mkdirSync(path.join(dir, 'sources'), { recursive: true });
const items = report.items.map((item, index) => {
  const s = item.source;
  if (path.basename(s.id) !== s.id) throw Error('Invalid source ID');
  const data = fs.readFileSync(s.wavPath);
  if (crypto.createHash('sha256').update(data).digest('hex') !== s.sha256) throw Error('Changed source WAV');
  const audioPath = path.join(dir, 'sources', s.id + '.wav');
  fs.writeFileSync(audioPath, data);
  return { index, id: s.id, audioPath, sha256: s.sha256, durationSeconds: s.durationSeconds,
    word: s.word, sessionId: s.sessionId, sessionName: s.sessionName, reference: s.referenceText,
    referenceRevision: s.revision, llamaText: item.hypothesis, llamaTotalMs: item.totalMs };
});
const file = path.join(dir, 'fixture.json');
fs.writeFileSync(file, JSON.stringify({ directory: dir, baselineReportId: reportId, items }, null, 2));
fs.writeFileSync(path.join(root, 'artifacts/openvino-fixture-path.txt'), file);
console.info(JSON.stringify({ file, items: items.length }));

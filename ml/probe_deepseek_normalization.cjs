// Six independent, paid text requests using the application's RouterAI settings.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { RouterChatEngine } = require('../dist-electron/electron/remote-chat.cjs');

const root = path.resolve(__dirname, '..');
const source = require('../docs/research/2026-11-04-gemma-silero-full-normalization.json');
assert.equal(process.argv[2], '--remote', 'Use --remote to run six paid RouterAI requests');
const prompt = fs.readFileSync(path.join(root, source.promptFile), 'utf8').replace(/\r\n/g, '\n').trim();
const promptSha256 = createHash('sha256').update(prompt).digest('hex');
assert.equal(promptSha256, source.promptSha256, 'Use exactly the Gemma comparison prompt');
assert.equal(source.inputs.length, 6);

const directory = path.join(root, 'artifacts', `deepseek-normalization-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(root, 'artifacts/deepseek-normalization-latest.txt'), directory);
const report = { promptFile: source.promptFile, promptSha256, inputs: source.inputs, results: [] };
const save = () => fs.writeFileSync(path.join(directory, 'results.json'), JSON.stringify(report, null, 2) + '\n');

async function main() {
  const engine = new RouterChatEngine(root);
  try {
    for (const input of source.inputs) {
      const messages = [{ role: 'system', content: prompt }, { role: 'user', content: input.text }];
      const result = await engine.chat({ requestId: randomUUID(), messages }, () => {});
      const { text, inferenceMs, environment } = result;
      report.results.push({ id: input.id, text, rawText: input.text, inferenceMs, environment,
        latinRemains: /\p{Script=Latin}/u.test(text), digitsRemain: /\p{Nd}/u.test(text) });
      save();
      console.log(JSON.stringify({ id: input.id, text, inferenceMs }));
    }
    report.finished = true;
  } finally {
    engine.dispose();
    save();
  }
}

main().catch(error => {
  console.error(error.details ?? error.message);
  process.exitCode = 1;
});

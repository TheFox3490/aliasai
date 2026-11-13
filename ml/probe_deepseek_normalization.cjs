// Paid text requests using the application's RouterAI settings.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HttpChatEngine, readRemoteCredentials } = require('../dist-electron/electron/remote-chat.cjs');
const { deepseekProfile } = require('../dist-electron/shared/model-profiles.js');

const root = path.resolve(__dirname, '..');
const source = require('../docs/research/2026-11-04-gemma-silero-full-normalization.json');
assert.equal(process.argv[2], '--remote', 'Use --remote to run paid RouterAI requests');
const twoStage = process.argv[3] === '--two-stage';
const promptFile = twoStage ? 'prompts/tts-normalization-gemma-v1.txt' : source.promptFile;
const readPrompt = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n').trim();
const prompt = readPrompt(promptFile);
const promptSha256 = createHash('sha256').update(prompt).digest('hex');
const stageTwoPromptFile = 'prompts/tts-normalization-cyrillic-v1.txt';
const stageTwoPrompt = twoStage ? readPrompt(stageTwoPromptFile) : null;
const reference = twoStage ? require('../docs/research/2026-11-04-gemma-tts-normalization.json') : source;
assert.equal(promptSha256, reference.promptSha256, 'Use exactly the Gemma comparison prompt');
assert.equal(source.inputs.length, 6);

const directory = path.join(root, 'artifacts', `deepseek-normalization-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const latestFile = twoStage ? 'deepseek-normalization-two-stage-latest.txt' : 'deepseek-normalization-latest.txt';
fs.writeFileSync(path.join(root, 'artifacts', latestFile), directory);
const report = { promptFile, promptSha256, inputs: source.inputs, results: [] };
if (twoStage) {
  report.stageTwoPromptFile = stageTwoPromptFile;
  report.stageTwoPromptSha256 = createHash('sha256').update(stageTwoPrompt).digest('hex');
}
const save = () => fs.writeFileSync(path.join(directory, 'results.json'), JSON.stringify(report, null, 2) + '\n');

async function main() {
  const engine = new HttpChatEngine({...deepseekProfile, reasoningEffort: 'high', temperature: 1}, () => readRemoteCredentials(root));
  try {
    for (const input of source.inputs) {
      let currentText = input.text;
      const prompts = twoStage ? [prompt, stageTwoPrompt] : [prompt];
      for (const [index, systemPrompt] of prompts.entries()) {
        const messages = [{ role: 'system', content: systemPrompt }, { role: 'user', content: currentText }];
        const result = await engine.chat({ requestId: randomUUID(), messages }, () => {});
        const { text, inferenceMs, environment } = result;
        report.results.push({ id: input.id, text, rawText: currentText, inferenceMs, environment,
          ...(twoStage ? { stage: index + 1 } : {}),
          latinRemains: /\p{Script=Latin}/u.test(text), digitsRemain: /\p{Nd}/u.test(text) });
        save();
        console.log(JSON.stringify({ id: input.id, stage: index + 1, text, inferenceMs }));
        currentText = text;
      }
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

// Fresh control using the existing app engine, with copied WAVs and no catalog writes.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const { LlamaServerEngine, gemmaConfiguration } = require(path.join(root, 'dist-electron/electron/llama.cjs'));
const fixture = JSON.parse(fs.readFileSync(fs.readFileSync(path.join(root, 'artifacts/openvino-fixture-path.txt'), 'utf8'), 'utf8'));
const engine = new LlamaServerEngine(root, 'gemma4-e4b-no-thinking');
const result = { backend: 'llama.cpp', config: gemmaConfiguration(root, 'gemma4-e4b-no-thinking', 8, 180000), items: [] };
const output = path.join(fixture.directory, 'llama-fresh-' + Date.now() + '.json');
const save = () => fs.writeFileSync(output, JSON.stringify(result, null, 2));
(async () => {
  try {
    for (const index of [15, 3, 9, 17, 15]) {
      const item = fixture.items[index], start = performance.now();
      const deadline = setTimeout(() => engine.dispose(), 180000);
      try {
        const r = await engine.transcribe({ requestId: 'ov-control-' + index, audioPath: item.audioPath,
          sha256: item.sha256, threads: 8 }, () => {});
        const value = { index, sourceSha256: item.sha256, totalMs: performance.now() - start, ...r };
        result.items.push(value);
        save();
        console.info(JSON.stringify({ index, totalMs: value.totalMs, inferenceMs: r.inferenceMs,
          cold: r.coldModel, text: r.text }));
      } finally {
        clearTimeout(deadline);
      }
    }
    result.finished = true;
    save();
  } finally {
    engine.dispose();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });

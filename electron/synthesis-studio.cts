import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, lstat, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { synthesisModels, validateNormalization, validateStudioText } from '../shared/tts.js';
import type { NormalizationConfig, NormalizedText, StudioRequest, SynthesisRecord, SynthesisResult, TtsVoice } from '../shared/tts.js';
import type { ChatMessage } from '../shared/dialogue.js';
import type { ModelProfile } from '../shared/model-profiles.js';
import { GemmaGenerationError, LlamaServerEngine } from './llama.cjs';
import { ModelProfiles } from './model-profiles.cjs';
import { RemoteChatError, RouterChatEngine } from './remote-chat.cjs';
import { PythonTtsEngine } from './tts.cjs';
import { runStudioPython } from './studio-process.cjs';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function inspectSynthesisWav(bytes: Buffer) {
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Ожидается PCM WAV.');
  let sampleRate = 0, frameBytes = 0, dataBytes = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > bytes.length) throw new Error('Обрезанный WAV синтеза.');
    if (type === 'fmt ' && size >= 16) {
      const channels = bytes.readUInt16LE(start + 2);
      sampleRate = bytes.readUInt32LE(start + 4); frameBytes = channels * 2;
      if (bytes.readUInt16LE(start) !== 1 || ![1, 2].includes(channels) || bytes.readUInt16LE(start + 14) !== 16 || sampleRate < 8000 || sampleRate > 192000) throw new Error('Ожидается PCM16 моно или стерео.');
    }
    if (type === 'data') dataBytes = size;
    offset = start + size + (size % 2);
  }
  const durationSeconds = dataBytes / (sampleRate * frameBytes);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 80 || dataBytes % frameBytes) throw new Error('Некорректная длительность WAV синтеза.');
  return { sampleRate, durationSeconds };
}
export function createChatEngine(root: string, profiles: ModelProfiles, profile: ModelProfile, backend: 'cpu' | 'vulkan') {
  return profile.kind === 'http' ? new RouterChatEngine(root, fetch, () => profiles.credentials(profile), profile)
    : new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', undefined, backend, profile.kind === 'managed' ? profile : undefined);
}

export class SynthesisStudio {
  private db: DatabaseSync;
  private directory: string;
  private silero: PythonTtsEngine;
  private active: { controller: AbortController; done: Promise<unknown> } | null = null;
  constructor(private root: string, userData: string, private profiles: ModelProfiles) {
    this.directory = path.join(userData, 'synthesis-audio');
    this.db = new DatabaseSync(path.join(userData, 'synthesis.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS clips (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    this.silero = new PythonTtsEngine(root, this.directory, { silero: true });
  }
  get busy() { return !!this.active; }
  async cancel() { const active = this.active; active?.controller.abort(new Error('Операция отменена.')); await active?.done.catch(() => {}); }
  close() { this.silero.dispose(); this.db.close(); }
  list(offset = 0): SynthesisRecord[] {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Некорректная страница истории.');
    return this.db.prepare('SELECT data FROM clips ORDER BY rowid DESC LIMIT 50 OFFSET ?').all(offset).map(row => JSON.parse(String(row.data)) as SynthesisRecord);
  }
  async audio(id: string) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Некорректный ID записи.');
    const row = this.db.prepare('SELECT data FROM clips WHERE id=?').get(id);
    if (!row) throw new Error('Запись не найдена.');
    const record = JSON.parse(String(row.data)) as SynthesisRecord;
    return this.readWav(path.join(this.directory, id + '.wav'), record.sha256);
  }
  private async readWav(file: string, sha256: string) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16_000_000) throw new Error('Некорректный WAV синтеза.');
    const bytes = await readFile(file);
    if (hash(bytes) !== sha256) throw new Error('WAV синтеза изменён.');
    return bytes;
  }
  private async run<T>(parent: AbortSignal | undefined, timeoutMs: number, work: (signal: AbortSignal) => Promise<T>) {
    if (this.active) throw new Error('Дождитесь окончания текущей операции или остановите её.');
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs), ...(parent ? [parent] : [])]);
    signal.throwIfAborted();
    const done = Promise.resolve().then(() => work(signal));
    this.active = { controller, done };
    try { return await done; } finally { this.active = null; }
  }
  async normalize(text: string, config: NormalizationConfig, parent?: AbortSignal): Promise<NormalizedText> {
    validateStudioText(text); validateNormalization(config);
    if (config.method === 'none') return { text, config, elapsedMs: 0 };
    return this.run(parent, config.method === 'rules' ? 30_000 : 240_000, async signal => {
      const start = performance.now();
      let output: string, model: ModelProfile | undefined;
      if (config.method === 'rules') {
        const response = await runStudioPython(this.root, 'tts-normalization', ['-u', 'ml/tts-normalization/normalize_text.py'], { text, latin: config.latin }, signal) as { text: string };
        output = response.text;
      } else {
        const profile = this.profiles.get(config.profileId!); model = profile;
        const prompt = await readFile(path.join(this.root, 'prompts', config.latin === 'cyrillic' ? 'tts-normalization-gemma-full-v1.txt' : 'tts-normalization-gemma-v1.txt'), 'utf8');
        output = await this.complete(profile, prompt.trim(), text, signal, 3072);
      }
      validateStudioText(output); signal.throwIfAborted();
      return { text: output, elapsedMs: performance.now() - start, config, ...(model ? { model: model.name, modelId: model.model } : {}) };
    });
  }
  async testProfile(id: string) {
    const profile = this.profiles.get(id);
    return this.run(undefined, 240_000, signal => this.complete(profile, 'Ответь одним словом: готов.', 'Проверка подключения.', signal, 32));
  }
  private async complete(profile: ModelProfile, prompt: string, text: string, signal: AbortSignal, maxTokens: number) {
    signal.throwIfAborted();
    const engine = createChatEngine(this.root, this.profiles, profile, profile.backend ?? 'vulkan');
    const stop = () => engine.dispose();
    signal.addEventListener('abort', stop, { once: true });
    try {
      const messages: ChatMessage[] = [{ role: 'system', content: prompt }, { role: 'user', content: text }];
      const result = await engine.chat({ requestId: randomUUID(), threads: 8, messages, maxTokens }, () => {});
      signal.throwIfAborted(); return result.text;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RemoteChatError || error instanceof GemmaGenerationError) throw new Error(error.details);
      throw error;
    } finally { signal.removeEventListener('abort', stop); stop(); }
  }
  synthesize(input: StudioRequest, parent?: AbortSignal) {
    if (!input || !Object.hasOwn(synthesisModels, input.model) || !(synthesisModels[input.model].voices as readonly string[]).includes(input.voice)
      || !['original', 'prepared', 'dialogue'].includes(input.source)) throw new Error('Выберите модель и голос синтеза.');
    validateStudioText(input.text); validateStudioText(input.original);
    if (input.normalization) {
      validateStudioText(input.normalization.text); validateNormalization(input.normalization.config);
      if (!Number.isFinite(input.normalization.elapsedMs) || input.normalization.elapsedMs < 0) throw new Error('Некорректный результат нормализации.');
    }
    return this.run(parent, 600_000, async signal => {
      const id = randomUUID(), createdAt = new Date().toISOString();
      const output = path.join(this.directory, id + '.wav');
      try {
        if (input.model !== 'silero') {
          this.silero.dispose();
          this.silero = new PythonTtsEngine(this.root, this.directory, { silero: true });
        }
        const result = input.model === 'silero'
          ? await this.silero.synthesize({ requestId: id, text: input.text, voice: input.voice as TtsVoice, language: 'Russian', threads: 4, seed: 42 }, { signal })
          : await this.otherTts(input, id, output, signal);
        signal.throwIfAborted();
        const record: SynthesisRecord = { ...input, id, createdAt, sha256: result.sha256,
          sampleRate: result.sampleRate, durationSeconds: result.durationSeconds, timing: result.timing, environment: result.environment };
        this.db.prepare('INSERT INTO clips VALUES (?,?)').run(id, JSON.stringify(record));
        return record;
      } catch (error) { await unlink(output).catch(() => {}); throw error; }
    });
  }
  private async otherTts(input: StudioRequest, id: string, output: string, signal: AbortSignal): Promise<SynthesisResult> {
    const start = performance.now();
    const base = path.join(this.root, 'artifacts', 'tts-jobs');
    await mkdir(base, { recursive: true });
    const scratch = await mkdtemp(path.join(base, id + '-'));
    try {
      const env = input.model === 'moss' ? 'moss-tts' : input.model === 'omni' ? 'omnivoice-tts' : 'tts';
      const result = await runStudioPython(this.root, env, ['-u', 'ml/tts/studio_job.py', input.model, scratch], { text: input.text, voice: input.voice }, signal) as {
        id: string; record: { wav: { sha256: string }; synthesisSeconds?: number; synthesisAndSaveSeconds?: number; timing?: { synthesisSeconds?: number }; [key: string]: unknown };
      };
      if (!/^[a-zA-Z0-9_-]+$/.test(result.id)) throw new Error('Некорректный результат синтеза.');
      const digest = result.record.wav.sha256;
      const bytes = await this.readWav(path.join(scratch, result.id + '.wav'), digest);
      const info = inspectSynthesisWav(bytes);
      await mkdir(this.directory, { recursive: true });
      signal.throwIfAborted();
      const saving = performance.now(); await writeFile(output, bytes, { flag: 'wx' });
      const synthesisMs = (result.record.synthesisSeconds ?? result.record.timing?.synthesisSeconds ?? result.record.synthesisAndSaveSeconds ?? 0) * 1000;
      const totalMs = performance.now() - start;
      const { command: _command, ...environment } = result.record;
      return { requestId: id, audioPath: output, wav: bytes, sha256: digest, sampleRate: info.sampleRate, durationSeconds: info.durationSeconds,
        coldModel: true, environment, timing: { readyMs: 0, modelLoadMs: 0, synthesisMs, saveMs: performance.now() - saving, totalMs,
          realTimeFactor: synthesisMs / 1000 / info.durationSeconds } };
    } finally {
      // A Windows handle can briefly outlive process cancellation. Cleanup must not replace the synthesis result or error.
      try {
        const resolved = await realpath(scratch);
        if (path.dirname(resolved) === await realpath(base) && path.basename(resolved).startsWith(id + '-')) {
          await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
        }
      } catch (error) { console.warn('Не удалось убрать временные файлы синтеза:', (error as NodeJS.ErrnoException).code); }
    }
  }
}

import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, lstat, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateNormalization, validateStudioText } from '../shared/tts.js';
import type { NormalizationConfig, NormalizedText, StudioRequest, SynthesisRecord } from '../shared/tts.js';
import type { ChatMessage } from '../shared/dialogue.js';
import type { ModelProfile } from '../shared/model-profiles.js';
import { ModelProfiles } from './model-profiles.cjs';
import { RemoteChatError, HttpChatEngine } from './remote-chat.cjs';
import { httpSpeech } from './speech-http.cjs';
import { profileRole } from '../shared/model-profiles.js';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function createChatEngine(profiles: ModelProfiles, profile: ModelProfile, updateTuning?: (profile: ModelProfile) => ModelProfile) {
  if (profileRole(profile) !== 'chat') throw new Error('Укажите HTTP-профиль собеседника во вкладке «Модели».');
  return new HttpChatEngine(profile, () => profiles.credentials(profile), fetch, updateTuning);
}
export class SynthesisStudio {
  private db: DatabaseSync;
  private directory: string;
  private active: { controller: AbortController; done: Promise<unknown> } | null = null;
  constructor(private root: string, userData: string, private profiles: ModelProfiles) {
    this.directory = path.join(userData, 'synthesis-audio');
    this.db = new DatabaseSync(path.join(userData, 'synthesis.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS clips (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  }
  get busy() { return !!this.active; }
  async cancel() { const active = this.active; active?.controller.abort(new Error('Операция отменена.')); await active?.done.catch(() => {}); }
  close() { this.db.close(); }
  list(offset = 0): SynthesisRecord[] {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Некорректная страница истории.');
    return this.db.prepare('SELECT data FROM clips ORDER BY rowid DESC LIMIT 50 OFFSET ?').all(offset).map(row => JSON.parse(String(row.data)) as SynthesisRecord);
  }
  savedNormalization(id: string): NormalizedText | undefined {
    const row = this.db.prepare('SELECT data FROM clips WHERE id=?').get(id);
    return row ? (JSON.parse(String(row.data)) as SynthesisRecord).normalization : undefined;
  }
  async audio(id: string) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Некорректный ID записи.');
    const row = this.db.prepare('SELECT data FROM clips WHERE id=?').get(id);
    if (!row) throw new Error('Запись не найдена.');
    const record = JSON.parse(String(row.data)) as SynthesisRecord;
    return this.readWav(path.join(this.directory, id + (record.mime === 'audio/mpeg' ? '.mp3' : '.wav')), record.sha256);
  }
  private async readWav(file: string, sha256: string) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32_000_044) throw new Error('Некорректный WAV синтеза.');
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
      let output: string, model: ModelProfile | undefined, reasoning: Pick<NormalizedText, 'reasoning_content' | 'reasoning_details'> = {};
      if (config.method === 'rules') {
        const rulesUrl = process.env.ALIASAI_RULES_URL ?? 'http://127.0.0.1:8082/aliasai/normalize';
        const request = await fetch(rulesUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, latin: config.latin }), signal, redirect: 'error' }).catch(error => {
          signal.throwIfAborted(); throw new Error('Сервис локальных правил недоступен.', { cause: error });
        });
        if (!request.ok) throw new Error(`Сервис локальных правил: HTTP ${request.status}.`);
        const response = await request.json() as { text: string };
        output = response.text;
      } else {
        const profile = this.profiles.get(config.profileId!); model = profile;
        const prompt = await readFile(path.join(this.root, 'prompts', config.latin === 'cyrillic' ? 'tts-normalization-gemma-full-v1.txt' : 'tts-normalization-gemma-v1.txt'), 'utf8');
        const result = await this.complete(profile, prompt.trim(), text, signal);
        output = result.text;
        reasoning = { reasoning_content: result.reasoning_content, reasoning_details: result.reasoning_details };
      }
      validateStudioText(output); signal.throwIfAborted();
      return { text: output, elapsedMs: performance.now() - start, config, ...(model ? { model: model.name, modelId: model.model } : {}),
        ...reasoning };
    });
  }
  async testProfile(id: string) {
    const profile = this.profiles.get(id);
    if (profileRole(profile) === 'tts') return this.run(undefined, 120_000, async signal => {
      await httpSpeech(this.profiles, profile, 'Проверка связи.', profile.voice!, signal);
      return 'получено аудио';
    });
    if (profileRole(profile) === 'asr') return this.run(undefined, 20_000, async signal => {
      const { endpoint, key } = await this.profiles.credentials(profile);
      const response = await fetch(endpoint.replace(/\/(?:audio\/transcriptions|chat\/completions)$/, '/models'), { signal, redirect: 'error',
        headers: key ? { Authorization: `Bearer ${key}` } : {} });
      if (!response.ok) throw new Error(`Список моделей: HTTP ${response.status}.`);
      const { data } = await response.json();
      if (!Array.isArray(data) || !data.some(entry => entry?.id === profile.model)) throw new Error('Модель отсутствует в списке сервера.');
      return 'модель найдена на сервере';
    });
    return this.run(undefined, 240_000, async signal => (await this.complete(profile, 'Ответь одним словом: готов.', 'Проверка подключения.', signal, 512)).text);
  }
  private async complete(profile: ModelProfile, prompt: string, text: string, signal: AbortSignal, maxTokens?: number) {
    signal.throwIfAborted();
    const engine = createChatEngine(this.profiles, profile);
    const stop = () => engine.dispose();
    signal.addEventListener('abort', stop, { once: true });
    try {
      const messages: ChatMessage[] = [{ role: 'system', content: prompt }, { role: 'user', content: text }];
      const result = await engine.chat({ requestId: randomUUID(), messages, maxTokens, independent: true }, () => {});
      signal.throwIfAborted(); return result;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RemoteChatError) throw new Error(error.details);
      throw error;
    } finally { signal.removeEventListener('abort', stop); stop(); }
  }
  synthesize(input: StudioRequest, parent?: AbortSignal) {
    if (!input || typeof input.voice !== 'string' || !input.voice.trim() || input.voice.length > 120
      || !['original', 'prepared', 'dialogue'].includes(input.source)) throw new Error('Выберите модель и голос синтеза.');
    const profile = this.profiles.get(input.model);
    if (profileRole(profile) !== 'tts') throw new Error('Выберите HTTP-профиль синтеза.');
    validateStudioText(input.text); validateStudioText(input.original);
    if (input.normalization) {
      validateStudioText(input.normalization.text); validateNormalization(input.normalization.config);
      if (!Number.isFinite(input.normalization.elapsedMs) || input.normalization.elapsedMs < 0) throw new Error('Некорректный результат нормализации.');
    }
    return this.run(parent, 600_000, async signal => {
      const id = randomUUID(), createdAt = new Date().toISOString();
      const result = await httpSpeech(this.profiles, profile, input.text, input.voice, signal);
      const output = path.join(this.directory, id + (result.mime === 'audio/mpeg' ? '.mp3' : '.wav'));
      try {
        await mkdir(this.directory, { recursive: true });
        signal.throwIfAborted();
        await writeFile(output, result.bytes, { flag: 'wx' });
        signal.throwIfAborted();
        const record: SynthesisRecord = { ...input, id, createdAt, sha256: result.sha256, mime: result.mime, profileName: profile.name,
          sampleRate: result.sampleRate, durationSeconds: result.durationSeconds, timing: result.timing, environment: result.environment };
        this.db.prepare('INSERT INTO clips VALUES (?,?)').run(id, JSON.stringify(record));
        return record;
      } catch (error) { await unlink(output).catch(() => {}); throw error; }
    });
  }
}

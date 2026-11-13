import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ModelProfile, ModelProfileInput, ProfileRole } from '../shared/model-profiles.js';
import { deepseekProfile, defaultProfiles, generationFields, inNumberBounds, profileRole, reasoningReplayFields, samplingParameters, temperatureBounds, thinkingEfforts, thinkingFormats, tokenLimitBounds, usesThinkingTemplate } from '../shared/model-profiles.js';
import { readRemoteCredentials } from './remote-chat.cjs';
import { migrateStore } from './sqlite-migration.cjs';
import { migrateGenerationProfile, migrateProfile } from './profile-migration.cjs';

export function modelEndpoint(value: string, role: ProfileRole = 'chat') {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Введите адрес сервера, например http://127.0.0.1:8080/v1.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Ожидается HTTP(S) URL без ключа и параметров.');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|audio\/transcriptions|audio\/speech)$/, '');
  const route = role === 'chat' ? '/chat/completions' : role === 'asr' ? '/audio/transcriptions' : '/audio/speech';
  url.pathname += route;
  return url.href;
}

type KeyStorage = { available(): Promise<boolean>; encrypt(value: string): Promise<Buffer>; decrypt(value: Buffer): Promise<string> };
export class ModelProfiles {
  private db: DatabaseSync;
  constructor(userData: string, private root: string, private keys: KeyStorage) {
    const file = path.join(userData, 'models.sqlite');
    this.db = new DatabaseSync(file);
    this.db.exec('CREATE TABLE IF NOT EXISTS models (id TEXT PRIMARY KEY, data TEXT NOT NULL, secret BLOB)');
    try {
      migrateStore(this.db, file, 2, !!this.db.prepare('SELECT 1 FROM models LIMIT 1').get(), version => {
        const update = this.db.prepare('UPDATE models SET data=? WHERE id=?');
        const migrate = version < 1 ? migrateProfile : migrateGenerationProfile;
        for (const row of this.db.prepare('SELECT id,data FROM models').all()) {
          update.run(JSON.stringify(migrate(JSON.parse(String(row.data)))), row.id);
        }
      });
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  list(): ModelProfile[] {
    const stored = this.db.prepare('SELECT data FROM models ORDER BY rowid').all().map(row => JSON.parse(String(row.data)) as ModelProfile);
    return [...defaultProfiles.filter(profile => !stored.some(row => row.id === profile.id)), ...stored];
  }
  get(id: string) {
    const result = this.list().find(profile => profile.id === id);
    if (!result) throw new Error('Профиль модели не найден.');
    return result;
  }
  async save(input: ModelProfileInput) {
    if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 120
      || typeof input.model !== 'string' || !input.model.trim() || input.model.length > 200 || !Number.isInteger(input.contextSize)
      || input.contextSize < 512 || input.contextSize > 4_194_304 || typeof input.audio !== 'boolean'
      || (input.key !== undefined && (typeof input.key !== 'string' || input.key.length > 4096))) throw new Error('Некорректные настройки модели.');
    const role = profileRole(input as ModelProfile);
    if (!['chat', 'asr', 'tts'].includes(role)) throw new Error('Неизвестная роль профиля.');
    const id = input.id ?? (role === 'chat' ? randomUUID() : `http:${randomUUID()}`);
    const prior = input.id ? this.get(input.id) : null;
    if (prior && profileRole(prior) !== role) throw new Error('Создайте новый профиль для другой роли.');
    const model: ModelProfile = { id, role, model: input.model.trim(), name: input.name.trim(), contextSize: input.contextSize,
      audio: role !== 'tts' && input.audio };
    for (const field of ['maxTokens', 'normalizationMaxTokens'] as const) {
      const value = input[field];
      if (value === undefined) continue;
      if (!(value === null && role === 'chat') && !inNumberBounds(value, tokenLimitBounds)) throw new Error('Некорректный бюджет генерации.');
      model[field] = value;
    }
    if (role === 'chat') {
      if (input.thinkingFormat !== undefined && !thinkingFormats.includes(input.thinkingFormat)) throw new Error('Неизвестный формат управления рассуждениями.');
      if (input.reasoningReplay !== undefined && !reasoningReplayFields.includes(input.reasoningReplay)) throw new Error('Неизвестное поле истории рассуждений.');
      if (input.preserveThinking !== undefined && typeof input.preserveThinking !== 'boolean') throw new Error('Некорректное значение preserve_thinking.');
      model.thinkingFormat = input.thinkingFormat;
      model.reasoningReplay = input.reasoningReplay;
      model.preserveThinking = input.preserveThinking;
      for (const fields of Object.values(generationFields)) {
        const effort = input[fields.effort], thinking = input[fields.thinking], temperature = input[fields.temperature];
        const sampling = input[fields.sampling];
        if (effort !== undefined && !thinkingEfforts(model.thinkingFormat).includes(effort)) throw new Error('Некорректное усилие рассуждений для этого API.');
        if (thinking !== undefined && (typeof thinking !== 'boolean' || !(usesThinkingTemplate(model.thinkingFormat) || model.thinkingFormat === 'deepseek'))) {
          throw new Error('Этот формат API не поддерживает отдельный переключатель thinking.');
        }
        if (temperature !== undefined && !inNumberBounds(temperature, temperatureBounds)) throw new Error('Температура должна быть от 0 до 2.');
        if (sampling !== undefined) {
          if (!sampling || typeof sampling !== 'object' || Array.isArray(sampling)) throw new Error('Некорректные параметры семплирования.');
          for (const [key, value] of Object.entries(sampling)) {
            const parameter = key as keyof typeof samplingParameters;
            if (!Object.hasOwn(samplingParameters, parameter) || !inNumberBounds(value, samplingParameters[parameter])) {
              throw new Error(`Некорректный параметр семплирования: ${key}.`);
            }
          }
          if (Object.keys(sampling).length) model[fields.sampling] = sampling;
        }
        model[fields.effort] = effort;
        model[fields.thinking] = thinking;
        model[fields.temperature] = temperature;
      }
    }
    if (role === 'tts') {
      if (!input.voice?.trim() || input.voice.length > 120 || !['wav', 'mp3', 'pcm'].includes(input.format ?? 'wav')) throw new Error('Укажите голос и формат ответа.');
      model.voice = input.voice.trim(); model.format = input.format ?? 'wav';
      if (model.format === 'pcm') {
        const rate = input.pcmSampleRate ?? 24000;
        if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) throw new Error('Укажите частоту PCM16 моно.');
        model.pcmSampleRate = rate;
      }
    }
    const old = this.db.prepare('SELECT secret FROM models WHERE id=?').get(id);
    let secret: Uint8Array | null = null;
    {
      model.endpoint = modelEndpoint(input.endpoint ?? '', role === 'asr' && model.audio ? 'chat' : role);
      const endpoint = new URL(model.endpoint);
      let key = input.key?.trim();
      if (!key && id === deepseekProfile.id && !prior?.endpoint) {
        const legacy = await readRemoteCredentials(this.root).catch(() => undefined);
        if (legacy?.endpoint === model.endpoint) key = legacy.key;
      }
      if (key && endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) throw new Error('Для ключа на удалённом сервере нужен HTTPS.');
      if (key) {
        if (!await this.keys.available()) throw new Error('Системное шифрование ключей недоступно.');
        secret = await this.keys.encrypt(key);
      } else if (prior?.endpoint === model.endpoint && old?.secret instanceof Uint8Array) secret = old.secret;
    }
    this.db.prepare('INSERT OR REPLACE INTO models VALUES (?,?,?)').run(id, JSON.stringify(model), secret);
    return model;
  }
  async credentials(profile: ModelProfile): Promise<{ key: string; endpoint: string }> {
    if (!profile.endpoint && profile.id === deepseekProfile.id) return readRemoteCredentials(this.root);
    const current = this.get(profile.id);
    if (!profile.endpoint || current.endpoint !== profile.endpoint) throw new Error('Адрес профиля изменился. Создайте новый диалог с актуальным профилем.');
    const row = this.db.prepare('SELECT secret FROM models WHERE id=?').get(profile.id);
    if (!(row?.secret instanceof Uint8Array) && ['http:router-asr', 'http:router-tts'].includes(profile.id)
        && new URL(profile.endpoint).origin === 'https://routerai.ru') {
      const router = await this.credentials(this.get(deepseekProfile.id)).catch(() => undefined);
      if (router && new URL(router.endpoint).origin === 'https://routerai.ru') return { endpoint: profile.endpoint, key: router.key };
    }
    return { endpoint: profile.endpoint, key: row?.secret instanceof Uint8Array ? await this.keys.decrypt(Buffer.from(row.secret)) : '' };
  }
}

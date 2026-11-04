import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ModelProfile, ModelProfileInput } from '../shared/model-profiles.js';
import { deepseekProfile, gemmaProfile } from '../shared/model-profiles.js';
import { readRemoteCredentials } from './remote-chat.cjs';

export function chatEndpoint(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Введите адрес сервера, например http://127.0.0.1:8080/v1.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Ожидается HTTP(S) URL без ключа и параметров.');
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/chat/completions')) url.pathname += '/chat/completions';
  return url.href;
}

type KeyStorage = { available(): Promise<boolean>; encrypt(value: string): Promise<Buffer>; decrypt(value: Buffer): Promise<string> };
export class ModelProfiles {
  private db: DatabaseSync;
  constructor(userData: string, private root: string, private keys: KeyStorage) {
    this.db = new DatabaseSync(path.join(userData, 'models.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS models (id TEXT PRIMARY KEY, data TEXT NOT NULL, secret BLOB)');
  }
  close() { this.db.close(); }
  list(): ModelProfile[] {
    const stored = this.db.prepare('SELECT data FROM models ORDER BY rowid').all().map(row => JSON.parse(String(row.data)) as ModelProfile);
    return [gemmaProfile, ...(!stored.some(row => row.id === deepseekProfile.id) ? [deepseekProfile] : []), ...stored];
  }
  get(id: string) {
    const result = this.list().find(profile => profile.id === id);
    if (!result) throw new Error('Профиль модели не найден.');
    return result;
  }
  async save(input: ModelProfileInput) {
    if (!input || !['managed', 'http'].includes(input.kind) || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 120
      || typeof input.model !== 'string' || !input.model.trim() || input.model.length > 200 || !Number.isInteger(input.contextSize)
      || input.contextSize < 512 || input.contextSize > 4_194_304 || typeof input.audio !== 'boolean'
      || !['none', 'preserve'].includes(input.reasoning) || (input.key !== undefined && (typeof input.key !== 'string' || input.key.length > 4096))) throw new Error('Некорректные настройки модели.');
    const id = input.id ?? randomUUID();
    const prior = input.id ? this.get(input.id) : null;
    if (prior?.kind === 'gemma' || (prior && prior.kind !== input.kind)) throw new Error('Создайте новый профиль для другого типа подключения.');
    if (id === deepseekProfile.id && (input.model.trim() !== deepseekProfile.model || input.audio || input.reasoning !== 'preserve')) throw new Error('Для другой модели создайте отдельный профиль. Этот профиль сохраняет историю DeepSeek.');
    const model: ModelProfile = { id, kind: input.kind, model: input.model.trim(), name: input.name.trim(), contextSize: input.contextSize,
      audio: input.audio, reasoning: input.kind === 'http' ? input.reasoning : 'none' };
    const old = this.db.prepare('SELECT secret FROM models WHERE id=?').get(id);
    let secret: Uint8Array | null = null;
    if (input.kind === 'http') {
      model.endpoint = chatEndpoint(input.endpoint ?? '');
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
    } else {
      const gguf = input.gguf?.trim(), projector = input.projector?.trim();
      if (!gguf || !path.isAbsolute(gguf) || !/\.gguf$/i.test(gguf)
        || (projector && (!path.isAbsolute(projector) || !/\.gguf$/i.test(projector))) || (model.audio && !projector)) throw new Error('Укажите абсолютный путь к GGUF и проектор для аудиовхода.');
      model.gguf = gguf; model.projector = projector; model.backend = input.backend === 'cpu' ? 'cpu' : 'vulkan';
    }
    this.db.prepare('INSERT OR REPLACE INTO models VALUES (?,?,?)').run(id, JSON.stringify(model), secret);
    return model;
  }
  async credentials(profile: ModelProfile) {
    if (profile.kind !== 'http') throw new Error('Для профиля не задан HTTP-сервер.');
    if (!profile.endpoint && profile.id === deepseekProfile.id) return readRemoteCredentials(this.root);
    const current = this.get(profile.id);
    if (!profile.endpoint || current.endpoint !== profile.endpoint) throw new Error('Адрес профиля изменился. Создайте новый диалог с актуальным профилем.');
    const row = this.db.prepare('SELECT secret FROM models WHERE id=?').get(profile.id);
    return { endpoint: profile.endpoint, key: row?.secret instanceof Uint8Array ? await this.keys.decrypt(Buffer.from(row.secret)) : '' };
  }
}

import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, lstat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { inspectWav } from '../shared/wav.js';
import { saveRecording, validateRecording } from './recordings.cjs';
import type { RecordingMetadata, SaveRecordingRequest } from '../shared/recording.js';
import type { AnnotationUpdate, CatalogPage, CatalogQuery, RecordingDetail, RecordingSummary, RecordingSession, SessionInput, SessionUpdate, SessionUpdateResult } from '../shared/catalog.js';
import type { AsrConfig, AsrResult, AsrRun, AsrRunPage, AsrRunStatus } from '../shared/asr.js';

type Row = Record<string, string | number | null>;
const statuses = ['draft', 'verified', 'excluded'];
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(value);
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const searchText = (values: string[]) => values.join('\n').toLocaleLowerCase('ru');
function validSession(value: unknown): value is SessionInput {
  const input = value as SessionInput | null;
  return !!input && typeof input.name === 'string' && !!input.name.trim() && input.name.length <= 120
    && typeof input.conditions === 'string' && input.conditions.length <= 4000 && typeof input.speaker === 'string' && input.speaker.length <= 120;
}

export class RecordingCatalog {
  readonly directory: string;
  readonly warnings: string[] = [];
  readonly db: DatabaseSync;

  private constructor(userData: string) {
    this.directory = path.join(userData, 'recordings');
    this.db = new DatabaseSync(path.join(userData, 'catalog.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
    if (version > 3) { this.db.close(); throw new Error('Каталог создан более новой версией AliasAI.'); }
    this.db.exec(`
      BEGIN;
      CREATE TABLE IF NOT EXISTS recordings (
        id TEXT PRIMARY KEY, wav_filename TEXT NOT NULL UNIQUE,
        started_at TEXT NOT NULL, microphone_label TEXT NOT NULL,
        sample_rate INTEGER NOT NULL, samples INTEGER NOT NULL, capture_json TEXT NOT NULL,
        sha256 TEXT NOT NULL, word TEXT NOT NULL DEFAULT '', conditions TEXT NOT NULL DEFAULT '',
        reference_text TEXT NOT NULL DEFAULT '', reference_status TEXT NOT NULL DEFAULT 'draft'
          CHECK(reference_status IN ('draft','verified','excluded')),
        search_text TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS recordings_date ON recordings(started_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS asr_runs (
        id TEXT PRIMARY KEY, recording_id TEXT NOT NULL REFERENCES recordings(id), source_sha256 TEXT NOT NULL,
        reference_revision INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
        status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','cancelled','timeout','interrupted')),
        config_json TEXT NOT NULL, environment_json TEXT, result_text TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
        model_load_ms REAL, inference_ms REAL, total_ms REAL, cold_model INTEGER, segments_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS asr_recording ON asr_runs(recording_id, started_at DESC);
    `);
    this.db.exec(`CREATE TABLE IF NOT EXISTS recording_sessions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, conditions TEXT NOT NULL, speaker TEXT NOT NULL, created_at TEXT NOT NULL);`);
    const columns = this.db.prepare('PRAGMA table_info(recordings)').all().map(row => row.name);
    if (!columns.includes('session_id')) this.db.exec('ALTER TABLE recordings ADD COLUMN session_id TEXT REFERENCES recording_sessions(id)');
    if (!columns.includes('deleted_at')) this.db.exec('ALTER TABLE recordings ADD COLUMN deleted_at TEXT');
    this.db.exec('PRAGMA user_version=3; COMMIT;');
  }

  static async open(userData: string) {
    await mkdir(path.join(userData, 'recordings'), { recursive: true });
    const catalog = new RecordingCatalog(userData);
    try { await catalog.importLegacy(); return catalog; }
    catch (error) { catalog.close(); throw error; }
  }

  close() { this.db.close(); }

  sessions(): RecordingSession[] {
    return (this.db.prepare('SELECT * FROM recording_sessions ORDER BY created_at DESC,rowid DESC').all() as Row[])
      .map(row => ({ id: String(row.id), name: String(row.name), conditions: String(row.conditions), speaker: String(row.speaker), createdAt: String(row.created_at) }));
  }

  createSession(input: SessionInput): RecordingSession {
    if (!validSession(input)) throw new Error('Некорректные условия сессии.');
    const value = { ...input, name: input.name.trim(), id: randomUUID(), createdAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO recording_sessions VALUES (?,?,?,?,?)').run(value.id, value.name, value.conditions, value.speaker, value.createdAt);
    return value;
  }

  updateSession(input: SessionUpdate): SessionUpdateResult {
    if (!input || !validId(input.id) || !validSession(input) || !validSession(input.expected) || typeof input.updateMatchingConditions !== 'boolean') throw new Error('Некорректные данные сессии.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT * FROM recording_sessions WHERE id=?').get(input.id) as Row | undefined;
      if (!previous) throw new Error('Сессия не найдена.');
      if (previous.name !== input.expected.name || previous.conditions !== input.expected.conditions || previous.speaker !== input.expected.speaker) {
        throw new Error('Сессия уже изменена. Закройте форму и откройте её заново, чтобы перечитать данные.');
      }
      const session: RecordingSession = { id: input.id, name: input.name.trim(), conditions: input.conditions, speaker: input.speaker, createdAt: String(previous.created_at) };
      this.db.prepare('UPDATE recording_sessions SET name=?,conditions=?,speaker=? WHERE id=?').run(session.name, session.conditions, session.speaker, session.id);
      const rows = this.db.prepare('SELECT * FROM recordings WHERE session_id=?').all(input.id) as Row[];
      const update = this.db.prepare('UPDATE recordings SET conditions=?,search_text=?,revision=revision+?,updated_at=? WHERE id=?');
      let updatedRecordings = 0;
      const now = new Date().toISOString();
      for (const row of rows) {
        // Preserve per-recording edits. Renaming/relabeling updates search even in trash.
        const changed = input.updateMatchingConditions && row.conditions === previous.conditions && row.conditions !== session.conditions;
        const conditions = changed ? session.conditions : String(row.conditions);
        if (changed) updatedRecordings++;
        update.run(conditions, searchText([String(row.id), String(row.microphone_label), String(row.word), conditions, String(row.reference_text), session.name, session.speaker]),
          Number(changed), changed ? now : String(row.updated_at), String(row.id));
      }
      this.db.exec('COMMIT');
      return { session, updatedRecordings };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  trash(id: string, trashed: boolean) {
    this.row(id);
    if (typeof trashed !== 'boolean') throw new Error('Некорректное действие корзины.');
    this.db.prepare('UPDATE recordings SET deleted_at=? WHERE id=?').run(trashed ? new Date().toISOString() : null, id);
    return this.get(id);
  }

  beginAsr(id: string, config: AsrConfig): AsrRun {
    const source = this.get(id);
    if (source.deletedAt) throw new Error('Сначала восстановите запись из корзины.');
    const runId = randomUUID();
    this.db.prepare(`INSERT INTO asr_runs (id,recording_id,source_sha256,reference_revision,started_at,status,config_json)
      VALUES (?,?,?,?,?,'running',?)`).run(runId, id, source.sha256, source.revision, new Date().toISOString(), JSON.stringify(config));
    return this.asrRun(runId);
  }

  private asrSummary(row: Row): AsrRun {
    return { id: String(row.id), recordingId: String(row.recording_id), sourceSha256: String(row.source_sha256),
      referenceRevision: Number(row.reference_revision), startedAt: String(row.started_at), finishedAt: row.finished_at === null ? null : String(row.finished_at),
      status: row.status as AsrRunStatus, config: JSON.parse(String(row.config_json)),
      environment: row.environment_json ? JSON.parse(String(row.environment_json)) : null,
      text: String(row.result_text), error: String(row.error), modelLoadMs: row.model_load_ms === null ? null : Number(row.model_load_ms),
      inferenceMs: row.inference_ms === null ? null : Number(row.inference_ms), totalMs: row.total_ms === null ? null : Number(row.total_ms),
      coldModel: row.cold_model === null ? null : Boolean(row.cold_model), segments: JSON.parse(String(row.segments_json)) };
  }

  asrRun(id: string): AsrRun {
    if (!validId(id)) throw new Error('Некорректный ID прогона.');
    const row = this.db.prepare('SELECT * FROM asr_runs WHERE id=?').get(id) as Row | undefined;
    if (!row) throw new Error('Прогон не найден.');
    return this.asrSummary(row);
  }

  finishAsr(id: string, status: Exclude<AsrRunStatus, 'running'>, totalMs: number, error = '', result?: AsrResult): AsrRun {
    if (!['succeeded','failed','cancelled','timeout','interrupted'].includes(status) || !Number.isFinite(totalMs) || totalMs < 0) throw new Error('Некорректный результат прогона.');
    this.db.prepare(`UPDATE asr_runs SET status=?,finished_at=?,total_ms=?,error=?,result_text=?,environment_json=?,
      model_load_ms=?,inference_ms=?,cold_model=?,segments_json=? WHERE id=? AND status='running'`).run(
      status, new Date().toISOString(), totalMs, error.slice(0, 4000), result?.text ?? '', result ? JSON.stringify(result.environment) : null,
      result?.modelLoadMs ?? null, result?.inferenceMs ?? null,
      result && result.environment.coldModelReported !== false ? Number(result.coldModel) : null, JSON.stringify(result?.segments ?? []), id);
    return this.asrRun(id);
  }

  listAsr(id: string, offset = 0): AsrRunPage {
    this.row(id);
    if (!Number.isInteger(offset) || offset < 0) throw new Error('Некорректная страница прогонов.');
    return {
      items: (this.db.prepare('SELECT * FROM asr_runs WHERE recording_id=? ORDER BY started_at DESC,rowid DESC LIMIT 50 OFFSET ?').all(id, offset) as Row[]).map(row => this.asrSummary(row)),
      total: Number(this.db.prepare('SELECT count(*) AS n FROM asr_runs WHERE recording_id=?').get(id)?.n),
    };
  }

  recoverAsr() {
    this.db.prepare(`UPDATE asr_runs SET status='interrupted',finished_at=?,error='Приложение завершилось до окончания прогона.' WHERE status='running'`).run(new Date().toISOString());
  }

  private insert(id: string, metadata: RecordingMetadata, wav: Uint8Array) {
    if (!validId(id)) throw new Error('Некорректный идентификатор записи.');
    const info = validateRecording({ wav, metadata });
    this.db.prepare(`INSERT INTO recordings
      (id,wav_filename,started_at,microphone_label,sample_rate,samples,capture_json,sha256,search_text,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, `${id}.wav`, metadata.startedAt, metadata.microphoneLabel,
      info.sampleRate, info.samples, JSON.stringify(metadata), hash(wav),
      searchText([id, metadata.microphoneLabel]), new Date().toISOString());
  }

  private async boundedFile(filename: string, maxBytes: number) {
    if (path.basename(filename) !== filename) throw new Error('Некорректное имя файла.');
    const target = path.join(this.directory, filename);
    const stat = await lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw new Error('Некорректный файл записи.');
    return readFile(target);
  }

  private async importLegacy() {
    const files = await readdir(this.directory);
    const indexed = this.db.prepare('SELECT id FROM recordings WHERE id=?');
    for (const filename of files.filter(name => name.endsWith('.json'))) {
      const id = filename.slice(0, -5);
      if (indexed.get(id)) continue;
      try {
        if (!validId(id)) throw new Error('Некорректное имя.');
        const raw = JSON.parse((await this.boundedFile(filename, 32000)).toString('utf8'));
        if (raw.id !== id) throw new Error('Идентификатор не совпадает с именем файла.');
        const wav = await this.boundedFile(`${id}.wav`, 44 + 192000 * 20 * 2);
        const metadata: RecordingMetadata = {
          schemaVersion: raw.schemaVersion, startedAt: raw.startedAt, stopReason: raw.stopReason,
          limitSeconds: raw.limitSeconds, microphoneLabel: raw.microphoneLabel, requested: raw.requested,
          trackSettings: raw.trackSettings, audioContextSampleRate: raw.audioContextSampleRate,
        };
        this.insert(id, metadata, wav);
      } catch (error) {
        this.warnings.push(`${filename}: ${error instanceof Error ? error.message : 'ошибка импорта'}`);
      }
    }
    for (const filename of files.filter(name => name.endsWith('.wav'))) {
      const id = filename.slice(0, -4);
      if (!indexed.get(id) && !files.includes(`${id}.json`)) this.warnings.push(`${filename}: нет параметров захвата JSON; файл оставлен на диске.`);
    }
  }

  async save(request: SaveRecordingRequest) {
    const context = request.context;
    if (context && (typeof context.word !== 'string' || context.word.length > 200 || (context.sessionId !== null && !validId(context.sessionId)))) throw new Error('Некорректные данные перед записью.');
    const session = context?.sessionId ? this.sessions().find(item => item.id === context.sessionId) : undefined;
    if (context?.sessionId && !session) throw new Error('Сессия записи не найдена.');
    const result = await saveRecording(this.directory, request);
    try {
      this.db.exec('BEGIN');
      this.insert(result.id, request.metadata, request.wav);
      this.db.prepare('UPDATE recordings SET word=?,conditions=?,session_id=?,search_text=? WHERE id=?').run(context?.word ?? '', session?.conditions ?? '', session?.id ?? null,
        searchText([result.id, request.metadata.microphoneLabel, context?.word ?? '', session?.name ?? '', session?.conditions ?? '', session?.speaker ?? '']), result.id);
      this.db.exec('COMMIT');
    }
    catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* BEGIN may fail on a closed/unavailable DB; still remove only our new files. */ }
      // Roll back only the two new files created by this failed save, never legacy data.
      await Promise.allSettled([unlink(result.wavPath), unlink(result.metadataPath)]);
      throw error;
    }
    return result;
  }

  private summary(row: Row): RecordingSummary {
    return {
      id: String(row.id), startedAt: String(row.started_at), microphoneLabel: String(row.microphone_label),
      sampleRate: Number(row.sample_rate), samples: Number(row.samples), durationSeconds: Number(row.samples) / Number(row.sample_rate),
      word: String(row.word), conditions: String(row.conditions), referenceText: String(row.reference_text),
      referenceStatus: row.reference_status as RecordingSummary['referenceStatus'],
      revision: Number(row.revision), updatedAt: String(row.updated_at),
      sessionId: row.session_id === null ? null : String(row.session_id), sessionName: String(row.session_name ?? ''), speaker: String(row.speaker ?? ''),
      deletedAt: row.deleted_at === null ? null : String(row.deleted_at),
    };
  }

  list(query: CatalogQuery = {}): CatalogPage {
    if (!query || typeof query !== 'object' || (query.query !== undefined && (typeof query.query !== 'string' || query.query.length > 300))
        || (query.status !== undefined && query.status !== 'all' && !statuses.includes(query.status))) throw new Error('Некорректный фильтр каталога.');
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 100;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Некорректная страница каталога.');
    const term = (query.query ?? '').trim().toLocaleLowerCase('ru');
    const status = query.status === 'all' ? '' : query.status ?? '';
    if ((query.trash !== undefined && typeof query.trash !== 'boolean') || (query.sessionId !== undefined && query.sessionId !== null && query.sessionId !== '' && !validId(query.sessionId))) throw new Error('Некорректный фильтр сессии.');
    const sessionId = query.sessionId === undefined ? '' : query.sessionId;
    const where = `WHERE instr(search_text,?)>0 AND (?='' OR reference_status=?) AND deleted_at IS ${query.trash ? 'NOT ' : ''}NULL AND (?='' OR session_id IS ?)`;
    const params = [term, status, status, sessionId, sessionId];
    const rows = this.db.prepare(`SELECT r.*,s.name AS session_name,s.speaker FROM recordings r LEFT JOIN recording_sessions s ON s.id=r.session_id ${where} ORDER BY started_at DESC,r.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as Row[];
    return {
      items: rows.map(row => this.summary(row)),
      total: Number(this.db.prepare(`SELECT count(*) AS n FROM recordings ${where}`).get(...params)?.n),
      totalAll: Number(this.db.prepare('SELECT count(*) AS n FROM recordings WHERE deleted_at IS NULL').get()?.n),
      trashTotal: Number(this.db.prepare('SELECT count(*) AS n FROM recordings WHERE deleted_at IS NOT NULL').get()?.n), warnings: this.warnings,
    };
  }

  private row(id: string): Row {
    if (!validId(id)) throw new Error('Некорректный идентификатор записи.');
    const row = this.db.prepare('SELECT r.*,s.name AS session_name,s.speaker FROM recordings r LEFT JOIN recording_sessions s ON s.id=r.session_id WHERE r.id=?').get(id) as Row | undefined;
    if (!row) throw new Error('Запись не найдена в каталоге.');
    return row;
  }

  get(id: string): RecordingDetail {
    const row = this.row(id);
    return { ...this.summary(row), metadata: JSON.parse(String(row.capture_json)),
      wavPath: path.join(this.directory, String(row.wav_filename)), sha256: String(row.sha256) };
  }

  async audio(id: string) {
    const row = this.row(id);
    const bytes = await this.boundedFile(String(row.wav_filename), 44 + 192000 * 20 * 2);
    inspectWav(bytes);
    if (hash(bytes) !== row.sha256) throw new Error('WAV изменён после добавления в каталог. Исходная запись не совпадает.');
    return bytes;
  }

  update(update: AnnotationUpdate): RecordingDetail {
    if (!update || !validId(update.id) || !Number.isInteger(update.expectedRevision) || update.expectedRevision < 0
        || typeof update.word !== 'string' || update.word.length > 200
        || typeof update.conditions !== 'string' || update.conditions.length > 4000
        || typeof update.referenceText !== 'string' || update.referenceText.length > 30000
        || !statuses.includes(update.referenceStatus)) throw new Error('Некорректная разметка записи.');
    if (update.referenceStatus === 'verified' && !update.referenceText.trim()) throw new Error('Для проверенного эталона заполните расшифровку. Для тишины и неразборчивых записей выберите «Исключено из оценки».');
    const current = this.row(update.id);
    if (current.deleted_at) throw new Error('Сначала восстановите запись из корзины.');
    const result = this.db.prepare(`UPDATE recordings SET word=?,conditions=?,reference_text=?,reference_status=?,
      search_text=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?`).run(
      update.word, update.conditions, update.referenceText, update.referenceStatus,
      searchText([update.id, String(current.microphone_label), update.word, update.conditions, update.referenceText, String(current.session_name ?? ''), String(current.speaker ?? '')]),
      new Date().toISOString(), update.id, update.expectedRevision);
    if (Number(result.changes) !== 1) throw new Error('Разметка изменена в другом окне. Скопируйте свой текст и перечитайте запись из каталога.');
    return this.get(update.id);
  }
}

import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, lstat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { saveRecording } from './recordings.cjs';
import { migrateStore } from './sqlite-migration.cjs';
import { validateDialogueConfig, validateDialogueSpeech } from '../shared/dialogue.js';
import type { Dialogue, DialogueConfig, DialogueSend, DialogueSpeech, DialogueSummary, DialogueTurn } from '../shared/dialogue.js';

const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(id);
export class DialogueStore {
  readonly db: DatabaseSync;
  readonly directory: string;
  private constructor(userData: string) {
    this.directory = path.join(userData, 'dialogue-audio');
    const file = path.join(userData, 'dialogues.sqlite');
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS dialogues(id TEXT PRIMARY KEY, created_at TEXT NOT NULL, config TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, dialogue_id TEXT NOT NULL REFERENCES dialogues(id), data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS turns_dialogue ON turns(dialogue_id);`);
    try {
      migrateStore(this.db, file, 1, !!this.db.prepare('SELECT 1 FROM dialogues LIMIT 1').get(), () => {
        this.db.exec('DELETE FROM dialogues WHERE NOT EXISTS (SELECT 1 FROM turns WHERE dialogue_id=dialogues.id)');
      });
    } catch (error) { this.db.close(); throw error; }
    for (const row of this.db.prepare('SELECT id,data FROM turns').all()) {
      const turn = JSON.parse(String(row.data)) as DialogueTurn;
      if (turn.status === 'pending') { turn.status = 'interrupted'; turn.error = 'Приложение закрылось во время ответа.'; this.update(turn); }
    }
  }
  static async open(userData: string) { await mkdir(path.join(userData, 'dialogue-audio'), { recursive: true }); return new DialogueStore(userData); }
  close() { this.db.close(); }
  list(): DialogueSummary[] {
    return this.db.prepare('SELECT d.*, (SELECT count(*) FROM turns WHERE dialogue_id=d.id) AS count FROM dialogues d ORDER BY rowid DESC LIMIT 200').all()
      .map(row => ({ id: String(row.id), createdAt: String(row.created_at), config: JSON.parse(String(row.config)), count: Number(row.count) }));
  }
  create(config: DialogueConfig): Dialogue {
    validateDialogueConfig(config);
    const id = randomUUID(), createdAt = new Date().toISOString();
    this.db.prepare('INSERT INTO dialogues VALUES (?,?,?)').run(id, createdAt, JSON.stringify(config));
    return { id, createdAt, config: { ...config }, turns: [], count: 0 };
  }
  updateSpeech(id: string, speech: DialogueSpeech) {
    validateDialogueSpeech(speech);
    const dialogue = this.get(id);
    dialogue.config.speech = speech;
    this.db.prepare('UPDATE dialogues SET config=? WHERE id=?').run(JSON.stringify(dialogue.config), id);
    return dialogue;
  }
  get(id: string): Dialogue {
    if (!validId(id)) throw new Error('Некорректный ID диалога.');
    const row = this.db.prepare('SELECT * FROM dialogues WHERE id=?').get(id);
    if (!row) throw new Error('Диалог не найден.');
    const turns = this.db.prepare('SELECT data FROM turns WHERE dialogue_id=? ORDER BY rowid').all(id).map(item => JSON.parse(String(item.data)) as DialogueTurn);
    return { id, createdAt: String(row.created_at), config: JSON.parse(String(row.config)), turns, count: turns.length };
  }
  async add(request: DialogueSend): Promise<DialogueTurn> {
    const dialogue = this.get(request.dialogueId);
    const saved = await saveRecording(this.directory, request);
    const turn: DialogueTurn = { id: randomUUID(), createdAt: request.metadata.startedAt, status: 'pending', audioId: saved.id,
      durationSeconds: saved.durationSeconds, transcript: '', reply: '', error: '', judge: null, tts: null, timing: {},
      environment: { sourceSha256: createHash('sha256').update(request.wav).digest('hex') } };
    try { this.db.prepare('INSERT INTO turns VALUES (?,?,?)').run(turn.id, dialogue.id, JSON.stringify(turn)); }
    catch (error) { await Promise.all([unlink(saved.wavPath), unlink(saved.metadataPath)].map(work => work.catch(() => {}))); throw error; }
    return turn;
  }
  update(turn: DialogueTurn) { this.db.prepare('UPDATE turns SET data=? WHERE id=?').run(JSON.stringify(turn), turn.id); }
  async audio(dialogueId: string, turnId: string) {
    const turn = this.get(dialogueId).turns.find(item => item.id === turnId);
    if (!turn || !validId(turn.audioId)) throw new Error('Реплика не найдена.');
    const audioPath = path.join(this.directory, turn.audioId + '.wav');
    const stat = await lstat(audioPath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 7_680_044) throw new Error('Некорректный аудиофайл диалога.');
    const bytes = await readFile(audioPath);
    const meta = JSON.parse(await readFile(path.join(this.directory, turn.audioId + '.json'), 'utf8'));
    // Hash the captured bytes once at creation and verify every subsequent use.
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const expected = turn.environment.sourceSha256;
    if (expected && expected !== sha256) throw new Error('WAV диалога изменён.');
    return { bytes, audioPath, sha256, metadata: meta };
  }
}

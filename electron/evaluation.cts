import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { RecordingCatalog } from './catalog.cjs';
import type { AsrManager } from './asr-manager.cjs';
import type { AsrRun } from '../shared/asr.js';
import { configModel } from '../shared/asr.js';
import type { EvaluationReport, EvaluationRequest } from '../shared/evaluation.js';
import { profileRules, scoreText } from '../shared/evaluation.js';

export class EvaluationManager {
  private active: EvaluationReport | null = null;
  constructor(private catalog: RecordingCatalog, private asr: AsrManager) {
    catalog.db.exec('CREATE TABLE IF NOT EXISTS evaluations (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, report_json TEXT NOT NULL)');
    const rows = catalog.db.prepare('SELECT report_json FROM evaluations').all();
    for (const row of rows) {
      const report = JSON.parse(String(row.report_json)) as EvaluationReport;
      if (report.status === 'running') this.finish(report, 'interrupted');
    }
  }
  private save(report: EvaluationReport) {
    this.catalog.db.prepare('INSERT INTO evaluations VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET report_json=excluded.report_json')
      .run(report.id, report.createdAt, JSON.stringify(report));
  }
  list(offset = 0) {
    if (!Number.isInteger(offset) || offset < 0) throw new Error('Некорректная страница отчётов.');
    return this.catalog.db.prepare('SELECT report_json FROM evaluations ORDER BY created_at DESC,rowid DESC LIMIT 50 OFFSET ?').all(offset)
      .map(row => { const { items, ...summary } = JSON.parse(String(row.report_json)) as EvaluationReport; return { ...summary, count: items.length }; });
  }
  get(id: string): EvaluationReport {
    if (typeof id !== 'string' || id.length > 160) throw new Error('Некорректный ID отчёта.');
    const row = this.catalog.db.prepare('SELECT report_json FROM evaluations WHERE id=?').get(id);
    if (!row) throw new Error('Отчёт не найден.');
    return JSON.parse(String(row.report_json));
  }
  status() { return this.active?.id ?? null; }
  contains(id: string) { return !!this.active?.items.some(item => item.source.id === id); }
  start(input: EvaluationRequest): EvaluationReport {
    if (this.active || this.asr.status().busy) throw new Error('Дождитесь завершения текущего распознавания.');
    if (!input || !Array.isArray(input.ids) || !input.ids.length || input.ids.length > 500 || new Set(input.ids).size !== input.ids.length
      || !Object.hasOwn(profileRules, input.profile) || !['new', 'latest'].includes(input.mode)) throw new Error('Выберите от 1 до 500 разных записей и профиль оценки.');
    const config = this.asr.configuration(input.threads, input.model ?? 'whisper-small');
    const sources = input.ids.map(id => this.catalog.get(id));
    if (sources.some(source => source.deletedAt)) throw new Error('Восстановите записи из корзины перед оценкой.');
    const report: EvaluationReport = { id: randomUUID(), createdAt: new Date().toISOString(), finishedAt: null, status: 'running',
      config, mode: input.mode, profile: input.profile, rules: profileRules[input.profile],
      items: sources.map((source, ordinal) => ({ ordinal, source, runId: null, status: 'pending', hypothesis: '', reason: '', score: null, totalMs: null, coldModel: null })) };
    this.save(report); this.active = report;
    // Yield so IPC returns before the first run. No labels/references enter AsrManager.
    void Promise.resolve().then(() => this.process(report)).catch(error => {
      if (this.active !== report) return;
      for (const item of report.items) if (item.status === 'pending' || item.status === 'running') { item.status = 'failed'; item.reason = String(error); }
      this.finish(report, 'completed'); this.active = null;
    });
    return structuredClone(report);
  }
  private async process(report: EvaluationReport) {
    for (const item of report.items) {
      await setImmediate();
      if (this.active !== report) return;
      item.status = 'running'; this.save(report);
      try {
        let run: AsrRun | undefined;
        if (report.mode === 'new') {
          if (JSON.stringify(this.asr.configuration(report.config.cpuThreads, configModel(report.config))) !== JSON.stringify(report.config)) throw new Error('Настройки модели изменились после начала пакета.');
          const job = this.asr.transcribe(item.source.id, report.config.cpuThreads, configModel(report.config));
          item.runId = this.asr.status().runId; this.save(report);
          run = await job;
        } else {
          // Latest matching attempt, including failures: never cherry-pick successful output.
          const row = this.catalog.db.prepare('SELECT id FROM asr_runs WHERE recording_id=? AND source_sha256=? AND config_json=? ORDER BY started_at DESC,rowid DESC LIMIT 1')
            .get(item.source.id, item.source.sha256, JSON.stringify(report.config));
          if (row) run = this.catalog.asrRun(String(row.id));
        }
        if (this.active !== report) return;
        if (!run) { item.status = 'skipped'; item.reason = 'Нет попытки с выбранными настройками'; }
        else {
          item.runId = run.id; item.hypothesis = run.text; item.totalMs = run.totalMs; item.coldModel = run.coldModel;
          if (run.sourceSha256 !== item.source.sha256 || JSON.stringify(run.config) !== JSON.stringify(report.config)) throw new Error('Источник или настройки прогона не совпадают со снимком пакета.');
          if (run.status !== 'succeeded') { item.status = run.status === 'cancelled' || run.status === 'interrupted' ? run.status : 'failed'; item.reason = run.error || run.status; }
          else { item.status = 'completed'; Object.assign(item, scoreText(item.source, run.text, report.profile)); }
        }
      } catch (error) {
        if (this.active !== report) return;
        item.status = 'failed'; item.reason = error instanceof Error ? error.message : String(error);
      }
      this.save(report);
    }
    if (this.active === report) { this.finish(report, 'completed'); this.active = null; }
  }
  private finish(report: EvaluationReport, status: 'completed' | 'cancelled' | 'interrupted') {
    report.status = status; report.finishedAt = new Date().toISOString();
    for (const item of report.items) if (item.status === 'pending' || item.status === 'running') {
      item.status = status === 'cancelled' ? 'cancelled' : 'interrupted'; item.reason = status === 'cancelled' ? 'Пакет остановлен пользователем' : 'Приложение завершилось до окончания пакета';
    }
    this.save(report);
  }
  cancel(interrupted = false) {
    const report = this.active;
    if (!report) return;
    this.active = null;
    this.asr.stop(interrupted ? 'interrupted' : 'cancelled');
    this.finish(report, interrupted ? 'interrupted' : 'cancelled');
  }
  dispose() { this.cancel(true); }
}

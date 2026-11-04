import os from 'node:os';
import type { RecordingCatalog } from './catalog.cjs';
import type { AsrConfig, AsrModel, AsrResult, AsrRun, AsrStatus } from '../shared/asr.js';

export interface AsrEngine {
  transcribe(input: { requestId: string; audioPath: string; sha256: string; threads: 4 | 8 }, phase: (value: AsrStatus['phase']) => void): Promise<AsrResult>;
  dispose(): void;
}

export class AsrManager {
  private engine: AsrEngine | null = null;
  private engineModel: AsrModel | null = null;
  private active: { id: string; recordingId: string; started: number; timer: ReturnType<typeof setTimeout>; resolve: (run: AsrRun) => void; reject: (error: unknown) => void } | null = null;
  private phase: AsrStatus['phase'] = 'idle';
  constructor(private catalog: RecordingCatalog, private createEngine: (model: AsrModel, config: AsrConfig) => AsrEngine,
    private makeConfiguration: (threads: 4 | 8, model: AsrModel) => AsrConfig, private timeoutMs = 180000) { catalog.recoverAsr(); }

  status(): AsrStatus { return { busy: !!this.active, phase: this.phase, recordingId: this.active?.recordingId ?? null, runId: this.active?.id ?? null }; }

  configuration(threads: 4 | 8, model: AsrModel = 'whisper-small') {
    if (![4, 8].includes(threads)) throw new Error('Можно выбрать 4 или 8 потоков CPU.');
    return this.makeConfiguration(threads, model);
  }

  transcribe(recordingId: string, threads: 4 | 8, model: AsrModel = 'whisper-small'): Promise<AsrRun> {
    if (this.active) throw new Error('Уже выполняется распознавание. Дождитесь результата или остановите его.');
    const config = this.configuration(threads, model);
    const source = this.catalog.get(recordingId);
    const run = this.catalog.beginAsr(recordingId, config);
    this.phase = 'starting';
    return new Promise<AsrRun>((resolve, reject) => {
      const job = { id: run.id, recordingId, started: performance.now(), timer: setTimeout(() => this.stop('timeout'), this.timeoutMs), resolve, reject };
      this.active = job;
      void (async () => {
        await this.catalog.audio(recordingId); // Verify the source; the worker verifies and reads its own immutable byte snapshot again.
        if (this.active !== job) return;
        if (this.engine && (this.engineModel !== model || config.pipeline === 'http-asr-v1')) { this.engine.dispose(); this.engine = null; }
        this.engine ??= this.createEngine(model, config); this.engineModel = model;
        const result = await this.engine.transcribe({ requestId: run.id, audioPath: source.wavPath, sha256: source.sha256, threads }, phase => {
          if (this.active === job) this.phase = phase;
        });
        if (this.active !== job) return;
        if (config.pipeline !== 'http-asr-v1' && result.environment.modelRevision !== config.revision) throw new Error('Ревизия модели изменилась во время работы. Перезапустите ASR перед следующим прогоном.');
        if (config.pipeline === 'qwen3-asr-0.6b-transformers-cpu-fp32-v1' && result.environment.runtimeLockSha256 !== config.runtimeLockSha256) throw new Error('Окружение Qwen изменилось. Перезапустите ASR перед следующим прогоном.');
        if (config.pipeline === 'gemma4-e4b-llama-cpu-v1' && (result.environment.runtimeLockSha256 !== config.runtimeLockSha256 || result.environment.modelLockSha256 !== config.modelLockSha256)) throw new Error('Файлы Gemma/llama.cpp изменились. Перезапустите модель.');
        if (config.pipeline !== 'http-asr-v1') result.environment = { ...result.environment, hostCpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, hostPlatform: process.platform, hostArch: process.arch };
        this.finish('succeeded', '', result);
      })().catch(error => {
        if (this.active === job) {
          this.finish('failed', error instanceof Error ? error.message : String(error));
          this.engine?.dispose(); this.engine = null;
        }
      });
    });
  }

  private finish(status: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted', error = '', result?: AsrResult) {
    const job = this.active;
    if (!job) return;
    this.active = null; this.phase = 'idle'; clearTimeout(job.timer);
    try { job.resolve(this.catalog.finishAsr(job.id, status, performance.now() - job.started, error, result)); }
    catch (err) { job.reject(err); }
  }

  stop(status: 'cancelled' | 'timeout' | 'interrupted' = 'cancelled') {
    this.finish(status, status === 'timeout' ? 'Превышено время ожидания ASR.' : status === 'interrupted' ? 'Приложение закрыто во время распознавания.' : 'Распознавание остановлено пользователем.');
    this.engine?.dispose(); this.engine = null;
  }

  dispose() { this.stop('interrupted'); }
}

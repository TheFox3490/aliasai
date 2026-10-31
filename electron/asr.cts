import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { RecordingCatalog } from './catalog.cjs';
import { isAsrModel } from '../shared/asr.js';
import type { AsrConfig, AsrModel, AsrResult, AsrRun, AsrStatus } from '../shared/asr.js';

export interface AsrEngine {
  transcribe(input: { requestId: string; audioPath: string; sha256: string; threads: 4 | 8 }, phase: (value: AsrStatus['phase']) => void): Promise<AsrResult>;
  dispose(): void;
}

export class PythonAsrEngine implements AsrEngine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private pending: { id: string; resolve: (value: AsrResult) => void; reject: (error: Error) => void; phase: (value: AsrStatus['phase']) => void } | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  constructor(private root: string, private model: AsrModel = 'whisper-small') {}

  private start() {
    if (this.ready) return this.ready;
    const python = path.join(this.root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (!existsSync(python)) throw new Error('Python ASR не подготовлен. Выполните настройку из README.');
    const gigaam = this.model === 'gigaam-v3-ctc';
    const modelDir = gigaam ? '.models/gigaam-v3-ctc-int8' : '.models/faster-whisper-small';
    if (!existsSync(path.join(this.root, modelDir, gigaam ? 'v3_ctc.int8.onnx' : 'model.bin'))) throw new Error('Локальная модель ASR не загружена. Подготовьте выбранную модель по README.');
    const child = spawn(python, ['-u', path.join(this.root, gigaam ? 'ml/gigaam_worker.py' : 'ml/asr_worker.py'), '--model-dir', path.join(this.root, modelDir),
      '--lock-file', path.join(this.root, gigaam ? 'ml/gigaam-model-lock.json' : 'ml/model-lock.json')], {
      cwd: this.root, windowsHide: true, stdio: 'pipe',
      env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', TOKENIZERS_PARALLELISM: 'false' },
    });
    this.child = child;
    let buffer = '';
    let stderr = '';
    this.ready = new Promise<void>((resolve, reject) => {
      this.rejectReady = reject;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk;
        if (buffer.length > 2_000_000) { this.fail(new Error('Слишком большой ответ ASR.')); child.kill(); return; }
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
          if (!line.trim()) continue;
          try {
            const message = JSON.parse(line);
            if (message.type === 'ready') { resolve(); this.rejectReady = null; }
            else if (message.type === 'fatal') this.fail(new Error(String(message.error)));
            else if (message.requestId === this.pending?.id) {
              if (message.type === 'phase' && ['loading', 'recognizing'].includes(message.phase)) this.pending?.phase(message.phase);
              else if (message.type === 'error') { this.pending?.reject(new Error(String(message.error))); this.pending = null; }
              else if (message.type === 'result') {
                const result = message as AsrResult;
                if (typeof result.text !== 'string' || result.text.length > 30000 || !Number.isFinite(result.inferenceMs) || result.inferenceMs < 0
                    || !Number.isFinite(result.modelLoadMs) || result.modelLoadMs < 0 || typeof result.coldModel !== 'boolean'
                    || !result.environment || !Array.isArray(result.segments) || result.segments.length > 500) throw new Error('Некорректный результат ASR.');
                this.pending?.resolve(result); this.pending = null;
              }
            }
          } catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); child.kill(); }
        }
      });
      child.on('error', error => this.fail(error));
      child.on('exit', code => { this.fail(new Error(`Процесс ASR завершился (${code}). ${stderr}`)); });
      child.stdin.on('error', error => this.fail(error));
    });
    return this.ready;
  }

  private fail(error: Error) {
    this.rejectReady?.(error); this.rejectReady = null;
    this.pending?.reject(error); this.pending = null;
    this.ready = null;
  }

  async transcribe(input: { requestId: string; audioPath: string; sha256: string; threads: 4 | 8 }, phase: (value: AsrStatus['phase']) => void) {
    await this.start();
    return new Promise<AsrResult>((resolve, reject) => {
      this.pending = { id: input.requestId, resolve, reject, phase };
      this.child!.stdin.write(JSON.stringify(input) + '\n');
    });
  }

  dispose() {
    this.fail(new Error('Процесс ASR остановлен.'));
    this.child?.kill(); this.child = null;
  }
}

export class AsrManager {
  private engine: AsrEngine | null = null;
  private engineModel: AsrModel | null = null;
  private active: { id: string; recordingId: string; started: number; timer: ReturnType<typeof setTimeout>; resolve: (run: AsrRun) => void; reject: (error: unknown) => void } | null = null;
  private phase: AsrStatus['phase'] = 'idle';
  constructor(private catalog: RecordingCatalog, private root: string,
    private createEngine: (model: AsrModel) => AsrEngine = model => new PythonAsrEngine(root, model), private timeoutMs = 180000) { catalog.recoverAsr(); }

  status(): AsrStatus { return { busy: !!this.active, phase: this.phase, recordingId: this.active?.recordingId ?? null, runId: this.active?.id ?? null }; }

  configuration(threads: 4 | 8, model: AsrModel = 'whisper-small'): AsrConfig {
    if (![4, 8].includes(threads)) throw new Error('Можно выбрать 4 или 8 потоков CPU.');
    if (!isAsrModel(model)) throw new Error('Неизвестная модель ASR.');
    let revision = 'not-prepared';
    try { revision = JSON.parse(readFileSync(path.join(this.root, model === 'gigaam-v3-ctc' ? 'ml/gigaam-model-lock.json' : 'ml/model-lock.json'), 'utf8')).revision; } catch { /* A failed setup attempt will still be recorded. */ }
    if (model === 'gigaam-v3-ctc') return { pipeline: 'gigaam-v3-ctc-onnx-int8-v1', model, repository: 'istupakov/gigaam-v3-onnx', revision,
      device: 'cpu', computeType: 'int8', cpuThreads: threads, language: 'ru', decoder: 'ctc-greedy', runtime: 'onnx-asr-0.12.0',
      preprocessing: 'pyav-16000-mono+gigaam-v3-numpy-v1', vadFilter: false, timeoutMs: this.timeoutMs };
    return { pipeline: 'faster-whisper-small-cpu-v1', model: 'small', repository: 'Systran/faster-whisper-small', revision,
      device: 'cpu', computeType: 'int8', cpuThreads: threads, language: 'ru', beamSize: 1, temperature: 0,
      conditionOnPreviousText: false, vadFilter: false, timeoutMs: this.timeoutMs };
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
        if (this.engine && this.engineModel !== model) { this.engine.dispose(); this.engine = null; }
        this.engine ??= this.createEngine(model); this.engineModel = model;
        const result = await this.engine.transcribe({ requestId: run.id, audioPath: source.wavPath, sha256: source.sha256, threads }, phase => {
          if (this.active === job) this.phase = phase;
        });
        if (this.active !== job) return;
        if (result.environment.modelRevision !== config.revision) throw new Error('Ревизия модели изменилась во время работы. Перезапустите ASR перед следующим прогоном.');
        result.environment = { ...result.environment, hostCpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, hostPlatform: process.platform, hostArch: process.arch };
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

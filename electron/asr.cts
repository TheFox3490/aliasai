import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AsrManager as CatalogAsrManager } from './asr-manager.cjs';
import { createHash } from 'node:crypto';
import type { RecordingCatalog } from './catalog.cjs';
import { isAsrModel, isGemmaModel } from '../shared/asr.js';
import type { AudioProfileId } from '../shared/model-profiles.js';
import { gemmaConfiguration, LlamaServerEngine } from './llama.cjs';
import type { AsrConfig, AsrModel, AsrResult, AsrRun, AsrStatus } from '../shared/asr.js';

type PythonModel = Exclude<AsrModel, import('../shared/asr.js').GemmaModel | AudioProfileId>;
const engineFiles: Record<PythonModel, { venv: string; directory: string; file: string; worker: string; lock: string }> = {
  'whisper-small': { venv: '.venv', directory: '.models/faster-whisper-small', file: 'model.bin', worker: 'ml/asr_worker.py', lock: 'ml/model-lock.json' },
  'gigaam-v3-ctc': { venv: '.venv', directory: '.models/gigaam-v3-ctc-int8', file: 'v3_ctc.int8.onnx', worker: 'ml/gigaam_worker.py', lock: 'ml/gigaam-model-lock.json' },
  'qwen3-asr-0.6b': { venv: 'ml/qwen/.venv', directory: '.models/qwen3-asr-0.6b', file: 'model.safetensors', worker: 'ml/qwen_worker.py', lock: 'ml/qwen-model-lock.json' },
};

export interface AsrEngine {
  transcribe(input: { requestId: string; audioPath: string; sha256: string; threads: 4 | 8 }, phase: (value: AsrStatus['phase']) => void): Promise<AsrResult>;
  dispose(): void;
}

export class PythonAsrEngine implements AsrEngine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private pending: { id: string; resolve: (value: AsrResult) => void; reject: (error: Error) => void; phase: (value: AsrStatus['phase']) => void } | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  constructor(private root: string, private model: PythonModel = 'whisper-small') {}

  private start() {
    if (this.ready) return this.ready;
    const files = engineFiles[this.model];
    const python = path.join(this.root, files.venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (!existsSync(python)) throw new Error('Python ASR не подготовлен. Выполните настройку из README.');
    if (!existsSync(path.join(this.root, files.directory, files.file))) throw new Error('Локальная модель ASR не загружена. Подготовьте выбранную модель по README.');
    const child = spawn(python, ['-u', path.join(this.root, files.worker), '--model-dir', path.join(this.root, files.directory),
      '--lock-file', path.join(this.root, files.lock)], {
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

function configuration(root: string, timeoutMs: number, threads: 4 | 8, model: AsrModel): AsrConfig {
    if (![4, 8].includes(threads)) throw new Error('Можно выбрать 4 или 8 потоков CPU.');
    if (!isAsrModel(model)) throw new Error('Неизвестная модель ASR.');
    if (isGemmaModel(model)) return gemmaConfiguration(root, model, threads, timeoutMs);
    let revision = 'not-prepared';
    try { revision = JSON.parse(readFileSync(path.join(root, engineFiles[model].lock), 'utf8')).revision; } catch { /* A failed setup attempt will still be recorded. */ }
    if (model === 'qwen3-asr-0.6b') {
      let runtimeLockSha256 = 'not-prepared';
      try { runtimeLockSha256 = createHash('sha256').update(readFileSync(path.join(root, 'ml/qwen/uv.lock'), 'utf8').replace(/\r\n/g, '\n')).digest('hex'); } catch { /* Setup failure is recorded. */ }
      return { pipeline: 'qwen3-asr-0.6b-transformers-cpu-fp32-v1', model, repository: 'Qwen/Qwen3-ASR-0.6B', revision,
        device: 'cpu', computeType: 'float32', cpuThreads: threads, language: 'ru', decoder: 'greedy', runtime: 'qwen-asr-0.0.6+transformers-4.57.6',
        runtimeLockSha256, preprocessing: 'pyav-16000-mono+qwen-processor-v1', context: '', maxNewTokens: 256,
        doSample: false, numBeams: 1, attention: 'sdpa', forcedAligner: false, timeoutMs: timeoutMs };
    }
    if (model === 'gigaam-v3-ctc') return { pipeline: 'gigaam-v3-ctc-onnx-int8-v1', model, repository: 'istupakov/gigaam-v3-onnx', revision,
      device: 'cpu', computeType: 'int8', cpuThreads: threads, language: 'ru', decoder: 'ctc-greedy', runtime: 'onnx-asr-0.12.0',
      preprocessing: 'pyav-16000-mono+gigaam-v3-numpy-v1', vadFilter: false, timeoutMs: timeoutMs };
    return { pipeline: 'faster-whisper-small-cpu-v1', model: 'small', repository: 'Systran/faster-whisper-small', revision,
      device: 'cpu', computeType: 'int8', cpuThreads: threads, language: 'ru', beamSize: 1, temperature: 0,
      conditionOnPreviousText: false, vadFilter: false, timeoutMs: timeoutMs };
  }

// Compatibility entry point for standalone benchmarks and tests.
export class AsrManager extends CatalogAsrManager {
  constructor(catalog: RecordingCatalog, root: string, createEngine: (model: AsrModel) => AsrEngine = model => {
    if (!isAsrModel(model)) throw new Error('Неизвестная модель ASR.');
    return isGemmaModel(model) ? new LlamaServerEngine(root, model) : new PythonAsrEngine(root, model);
  }, timeoutMs = 180000) { super(catalog, createEngine, (threads, model) => configuration(root, timeoutMs, threads, model), timeoutMs); }
}

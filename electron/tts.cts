import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, readFile, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { inspectWav } from '../shared/wav.js';
import { sileroTtsVoices, validateSynthesisRequest } from '../shared/tts.js';
import type { SynthesisEngine, SynthesisPhase, SynthesisRequest, SynthesisResult } from '../shared/tts.js';

type RawResult = Omit<SynthesisResult, 'wav' | 'timing'> & { modelLoadMs: number; synthesisMs: number; saveMs: number; realTimeFactor: number };
type Pending = { id: string; resolve: (result: RawResult) => void; reject: (error: Error) => void; phase?: (phase: SynthesisPhase) => void };
export class PythonTtsEngine implements SynthesisEngine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private pending: Pending | null = null;
  private disposed = false;
  private busy = false;
  constructor(private root: string, readonly outputDirectory: string,
    private options: { timeoutMs?: number; launch?: (args: string[]) => ChildProcessWithoutNullStreams; silero?: boolean } = {}) {
    this.outputDirectory = path.resolve(outputDirectory);
  }
  private stop(error: Error) {
    const child = this.child; this.child = null;
    this.rejectReady?.(error); this.rejectReady = null;
    this.pending?.reject(error); this.pending = null; this.ready = null;
    child?.kill();
  }
  private async start(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.disposed) throw new Error('TTS остановлен.');
    if (this.ready) return this.ready;
    await mkdir(this.outputDirectory, { recursive: true });
    signal.throwIfAborted();
    if (this.disposed) throw new Error('TTS остановлен.');
    const folder = this.options.silero ? 'ml/silero-tts' : 'ml/tts';
    const args = ['-u', path.join(this.root, folder, 'worker.py'), '--model-dir', path.join(this.root, this.options.silero ? '.models/silero-tts-v5_6-ru' : '.models/qwen3-tts-0.6b-customvoice'),
      '--lock-file', path.join(this.root, folder, 'model-lock.json'), '--output-dir', this.outputDirectory];
    const child = this.options.launch ? this.options.launch(args) : spawn(path.join(this.root, folder, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'), args,
      { cwd: this.root, windowsHide: true, stdio: 'pipe', env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' } });
    this.child = child;
    this.ready = new Promise<void>((resolve, reject) => {
      this.rejectReady = reject;
      let buffer = '', stderr = '';
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-3000); });
      child.stdout.on('data', (chunk: string) => {
        if (this.child !== child) return;
        buffer += chunk;
        if (buffer.length > 1_000_000) { this.stop(new Error('Слишком большой ответ TTS.')); return; }
        let end: number;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (!line.trim()) continue;
          try {
            const message = JSON.parse(line);
            if (message.type === 'ready') {
              if (message.protocolVersion !== 1) throw new Error('Несовместимый протокол TTS.');
              resolve(); this.rejectReady = null;
            } else if (message.type === 'fatal') throw new Error(String(message.error));
            else if (message.requestId === this.pending?.id) {
              if (message.type === 'phase') {
                if (!['loading', 'synthesizing', 'saving'].includes(message.phase)) throw new Error('Некорректная фаза TTS.');
                this.pending?.phase?.(message.phase);
              } else if (message.type === 'error') { this.pending?.reject(new Error(String(message.error))); this.pending = null; }
              else if (message.type === 'result') { this.pending?.resolve(message); this.pending = null; }
            }
          } catch (error) { this.stop(error instanceof Error ? error : new Error(String(error))); return; }
        }
      });
      child.on('error', error => { if (this.child === child) this.stop(error); });
      child.stdin.on('error', error => { if (this.child === child) this.stop(error); });
      child.on('exit', code => { if (this.child === child) this.stop(new Error(`Процесс TTS завершился (${code}). ${stderr}`)); });
    });
    return this.ready;
  }
  async synthesize(request: SynthesisRequest, options: { signal?: AbortSignal; phase?: (phase: SynthesisPhase) => void } = {}): Promise<SynthesisResult> {
    validateSynthesisRequest(request, this.options.silero ? sileroTtsVoices : undefined); options.signal?.throwIfAborted();
    if (this.disposed) throw new Error('TTS остановлен.');
    if (this.busy) throw new Error('Уже выполняется синтез.');
    this.busy = true;
    const started = performance.now();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : [])]);
    const abort = () => this.stop(signal.reason instanceof Error ? signal.reason : new Error('Синтез отменён.'));
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('Превышено время ожидания TTS.')), this.options.timeoutMs ?? 600000);
    try {
      await this.start(signal); signal.throwIfAborted(); const readyMs = performance.now() - started;
      if (this.disposed || !this.child) throw new Error('TTS остановлен.');
      const result = await new Promise<RawResult>((resolve, reject) => {
        this.pending = { id: request.requestId, resolve, reject, phase: options.phase };
        this.child!.stdin.write(JSON.stringify(request) + '\n');
      });
      signal.throwIfAborted();
      if (typeof result.audioPath !== 'string' || path.resolve(result.audioPath) !== path.join(this.outputDirectory, request.requestId + '.wav')
        || !/^[a-f0-9]{64}$/.test(result.sha256) || !result.environment || typeof result.coldModel !== 'boolean'
        || ![result.modelLoadMs, result.synthesisMs, result.saveMs, result.realTimeFactor, result.durationSeconds].every(v => Number.isFinite(v) && v >= 0)) throw new Error('Некорректный результат TTS.');
      const stat = await lstat(result.audioPath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 16_000_000) throw new Error('Некорректный WAV синтеза.');
      const wav = new Uint8Array(await readFile(result.audioPath)); signal.throwIfAborted();
      if (this.disposed) throw new Error('TTS остановлен.');
      if (createHash('sha256').update(wav).digest('hex') !== result.sha256) throw new Error('WAV синтеза изменён.');
      const info = inspectWav(wav, 80);
      if (info.sampleRate !== result.sampleRate || Math.abs(info.durationSeconds - result.durationSeconds) > .001 || info.durationSeconds <= 0 || info.durationSeconds >= 80) throw new Error('WAV не соответствует результату TTS.');
      return { requestId: request.requestId, audioPath: result.audioPath, sha256: result.sha256, wav, sampleRate: result.sampleRate, durationSeconds: result.durationSeconds,
        coldModel: result.coldModel, environment: result.environment,
        timing: { readyMs, modelLoadMs: result.modelLoadMs, synthesisMs: result.synthesisMs, saveMs: result.saveMs, totalMs: performance.now() - started, realTimeFactor: result.realTimeFactor } };
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); this.busy = false; }
  }
  dispose() { this.disposed = true; this.stop(new Error('TTS остановлен.')); }
}

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createReadStream, readFileSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import path from 'node:path';
import type { AsrResult, AsrStatus, GemmaConfig, GemmaModel } from '../shared/asr.js';
import type { AsrEngine } from './asr.cjs';
import { inspectWav } from '../shared/wav.js';
import type { ChatMessage } from '../shared/dialogue.js';
import type { ModelProfile } from '../shared/model-profiles.js';
import { dialogueContextSize, dialogueMaxReplyTokens, dialoguePrompt, dialoguePromptVersion } from '../shared/dialogue.js';

export class GemmaGenerationError extends Error {
  constructor(readonly kind: 'context' | 'generation', readonly details: string) {
    super(kind === 'context'
      ? `Контекст диалога переполнен: лимит ${dialogueContextSize.toLocaleString('ru-RU')} токенов. История не сокращалась. Запись сохранена; начните новый диалог.`
      : 'Не удалось получить завершённый ответ Gemma. Запись и история сохранены. Подробности доступны ниже.');
    this.name = 'GemmaGenerationError';
  }
}

export function llamaHttpError(status: number, body: string) {
  const detail = `llama.cpp HTTP ${status}: ${body.slice(0, 700)}`;
  return /exceed_context_size|context_length_exceeded|context.{0,80}(?:exceed|too (?:large|long)|overflow)|(?:exceed|too (?:large|long)).{0,80}context|too many tokens/i.test(body)
    ? new GemmaGenerationError('context', detail) : new Error(detail);
}

type Manifest = { repository: string; revision?: string; version?: string; directory?: string; server?: string; files: Record<string, { bytes: number; sha256: string }> };
export const gemmaPrompt = 'Дословно расшифруй русскую речь на аудиозаписи. Сохрани повторы, оговорки и слова-паразиты. Не пересказывай, не исправляй речь и не добавляй пояснения. Выведи только расшифровку.';
const hashFileText = (file: string) => createHash('sha256').update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex');
export function gemmaConfiguration(root: string, model: GemmaModel, threads: 4 | 8, timeoutMs: number): GemmaConfig {
  let revision = 'not-prepared', runtimeHash = 'not-prepared', modelHash = 'not-prepared';
  try { revision = JSON.parse(readFileSync(path.join(root, 'ml/gemma-model-lock.json'), 'utf8')).revision; modelHash = hashFileText(path.join(root, 'ml/gemma-model-lock.json')); } catch { /* Setup failure is recorded. */ }
  try { runtimeHash = hashFileText(path.join(root, 'ml/llama-runtime-lock.json')); } catch { /* Setup failure is recorded. */ }
  return { pipeline: 'gemma4-e4b-llama-cpu-v1', model, repository: 'unsloth/gemma-4-E4B-it-qat-GGUF', revision,
    device: 'cpu', computeType: 'mixed-gguf', quantization: 'UD-Q4_K_XL', projector: 'mmproj-BF16.gguf', cpuThreads: threads,
    language: 'ru', runtime: 'llama.cpp-b12032-win-cpu-x64', runtimeLockSha256: runtimeHash, modelLockSha256: modelHash,
    contextSize: dialogueContextSize, temperature: 1, topP: .95, topK: 64, minP: .05, seed: 42, maxTokens: 4096,
    enableThinking: model === 'gemma4-e4b-thinking', prompt: gemmaPrompt, promptVersion: 'ru-verbatim-v1',
    cachePrompt: false, parallel: 1, reasoningFormat: 'deepseek', timeoutMs };
}

export async function verifyLlamaAssets(root: string, signal: AbortSignal, backend: 'cpu' | 'vulkan' = 'cpu', custom?: ModelProfile) {
  const model = custom ? { repository: custom.model, files: {} } as Manifest : JSON.parse(readFileSync(path.join(root, 'ml/gemma-model-lock.json'), 'utf8')) as Manifest;
  const runtime = JSON.parse(readFileSync(path.join(root, backend === 'cpu' ? 'ml/llama-runtime-lock.json' : 'ml/llama-vulkan-runtime-lock.json'), 'utf8')) as Manifest;
  const required = ['gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf', 'mmproj-BF16.gguf'];
  if ((!custom && (model.repository !== 'unsloth/gemma-4-E4B-it-qat-GGUF' || required.some(f => !model.files[f]) || Object.keys(model.files).length !== 2))
      || runtime.repository !== 'ggml-org/llama.cpp' || runtime.version !== 'b12032' || runtime.directory !== (backend === 'cpu' ? '.runtime/llama-b12032' : '.runtime/llama-b12032-vulkan')
      || runtime.server !== 'llama-server.exe' || !runtime.files[runtime.server]) throw new Error('Некорректный manifest Gemma/llama.cpp.');
  if (custom) for (const file of [custom.gguf!, ...(custom.projector ? [custom.projector] : [])]) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 16) throw new Error('Некорректный GGUF: ' + path.basename(file));
  }
  for (const [directory, manifest] of [[path.join(root, '.models/gemma-4-e4b-qat'), model], [path.join(root, runtime.directory), runtime]] as const) {
    for (const [name, expected] of Object.entries(manifest.files)) {
      if (path.basename(name) !== name) throw new Error('Некорректный путь файла модели/runtime.');
      const file = path.join(directory, name), stat = await lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== expected.bytes) throw new Error(`Отсутствует или изменён файл: ${name}`);
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
      if (hash.digest('hex') !== expected.sha256) throw new Error(`Контрольная сумма файла не совпадает: ${name}`);
      signal.throwIfAborted();
    }
  }
  return { model, runtime };
}

export function llamaArguments(root: string, config: GemmaConfig, port: number, key: string): string[] {
  const args = ['-m', path.join(root, '.models/gemma-4-e4b-qat/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf'), '--mmproj', path.join(root, '.models/gemma-4-e4b-qat/mmproj-BF16.gguf'),
    '-c', String(config.contextSize), '--jinja', '--temp', '1.0', '--top-p', '0.95', '--top-k', '64',
    '--host', '127.0.0.1', '--port', String(port), '--api-key', key, '--threads', String(config.cpuThreads), '--parallel', '1',
    '-ngl', '0', '--no-mmproj-offload', '--no-ui', '--no-cache-prompt', '--no-context-shift'];
  if (!config.enableThinking) args.push('--chat-template-kwargs', JSON.stringify({ enable_thinking: false }));
  return args;
}

export function gemmaRequest(config: GemmaConfig, audio: Uint8Array) {
  return { messages: [{ role: 'user', content: [{ type: 'text', text: config.prompt }, { type: 'input_audio', input_audio: { data: Buffer.from(audio).toString('base64'), format: 'wav' } }] }],
    temperature: config.temperature, top_p: config.topP, top_k: config.topK, min_p: config.minP, seed: config.seed,
    max_tokens: config.maxTokens, cache_prompt: false, stream: false, reasoning_format: config.reasoningFormat };
}

export function parseGemmaResponse(response: any, contextSize?: number) {
  const choice = response?.choices?.[0];
  const inputTokens = response?.usage?.prompt_tokens, outputTokens = response?.usage?.completion_tokens;
  if (choice?.finish_reason === 'length' && contextSize && Number.isInteger(inputTokens) && Number.isInteger(outputTokens)
      && inputTokens + outputTokens >= contextSize - 1) {
    throw new GemmaGenerationError('context', `Контекст закончился во время ответа: ${inputTokens} входных + ${outputTokens} выходных токенов, лимит ${contextSize}. Частичный ответ не принят.`);
  }
  if (!choice || choice.finish_reason !== 'stop') throw new Error(`Gemma не завершила ответ (${choice?.finish_reason ?? 'нет результата'}); частичная расшифровка не принята.`);
  if (choice.message?.tool_calls?.length || typeof choice.message?.content !== 'string' || choice.message.content.length > 30000) throw new Error('Некорректная расшифровка Gemma.');
  if (/<\|channel>|<channel\|>|<think>|<\/think>/i.test(choice.message.content)) throw new Error('Ответ содержит неразобранные маркеры мышления; он не включён в метрики.');
  return { text: choice.message.content.trim(), reasoningCharacters: typeof choice.message.reasoning_content === 'string' ? choice.message.reasoning_content.length : 0 };
}

export interface LlamaPlatform {
  verify: typeof verifyLlamaAssets;
  launch: (executable: string, args: string[]) => ChildProcess;
}
const nativePlatform: LlamaPlatform = { verify: verifyLlamaAssets, launch: (executable, args) => spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HF_HUB_OFFLINE: '1' } }) };
async function freePort() {
  const server = createServer(); await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as { port: number }).port; await new Promise<void>(resolve => server.close(() => resolve())); return port;
}

export class LlamaServerEngine implements AsrEngine {
  private child: ChildProcess | null = null;
  private controller: AbortController | null = null;
  private threads: 4 | 8 | null = null;
  private base = '';
  private key = '';
  private environment: Record<string, unknown> = {};
  private busy = false;
  private disposed = false;
  constructor(private root: string, private model: GemmaModel, private platform: LlamaPlatform = nativePlatform,
    private dialogueBackend?: 'cpu' | 'vulkan', private custom?: ModelProfile) {}

  private async request(endpoint: string, signal: AbortSignal, body?: unknown) {
    const response = await fetch(this.base + endpoint, { method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal });
    const text = await response.text();
    if (text.length > 2_000_000) throw new Error('Слишком большой ответ llama.cpp.');
    if (!response.ok) throw llamaHttpError(response.status, text);
    return JSON.parse(text);
  }

  async transcribe(input: { requestId: string; audioPath?: string; sha256?: string; threads: 4 | 8; messages?: ChatMessage[]; maxTokens?: number }, phase: (value: AsrStatus['phase']) => void): Promise<AsrResult> {
    if (this.disposed) throw new Error('Процесс Gemma остановлен.');
    if (this.busy) throw new Error('Уже выполняется запрос Gemma.');
    if (![4, 8].includes(input.threads)) throw new Error('Некорректное число потоков.');
    if (!!input.messages !== (this.dialogueBackend !== undefined)) throw new Error('Используйте отдельный API диалога или исследовательской транскрипции.');
    this.busy = true;
    try {
      let audio = Buffer.alloc(0);
      if (input.audioPath) {
        const stat = await lstat(input.audioPath);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 44 + 192000 * 20 * 2) throw new Error('Некорректный WAV.');
        audio = await readFile(input.audioPath);
        if (createHash('sha256').update(audio).digest('hex') !== input.sha256) throw new Error('Контрольная сумма исходного WAV не совпадает.');
        const info = inspectWav(new Uint8Array(audio));
        if (info.durationSeconds <= 0 || info.durationSeconds > 20) throw new Error('Ожидается WAV длительностью до20 секунд.');
      } else if (!input.messages || input.messages.some(message => typeof message.content !== 'string')) throw new Error('Нужен исходный WAV.');
      if (this.disposed) throw new Error('Процесс Gemma остановлен.');
      const config = gemmaConfiguration(this.root, this.model, input.threads, 180000);
      if (this.custom) config.contextSize = this.custom.contextSize;
      const cold = !this.child || this.threads !== input.threads;
      let loadMs = 0;
      if (cold) {
        this.stopServer();
        const controller = new AbortController(); this.controller = controller; const { signal } = controller;
        const assets = await (this.platform === nativePlatform ? verifyLlamaAssets(this.root, signal, this.dialogueBackend, this.custom) : this.platform.verify(this.root, signal)); signal.throwIfAborted();
        const port = await freePort(); signal.throwIfAborted(); this.base = `http://127.0.0.1:${port}`; this.key = randomUUID();
        phase('loading'); const start = performance.now();
        const args = llamaArguments(this.root, config, port, this.key);
        if (this.dialogueBackend === 'vulkan') {
          args[args.indexOf('-ngl') + 1] = 'all'; args.splice(args.indexOf('--no-mmproj-offload'), 1);
          args.push('--device', 'Vulkan0', '--mmproj-device', 'Vulkan0');
        }
        if (this.custom) {
          args[args.indexOf('-m') + 1] = this.custom.gguf!;
          const projector = args.indexOf('--mmproj');
          if (this.custom.projector) args[projector + 1] = this.custom.projector;
          else {
            args.splice(projector, 2);
            for (const [flag, count] of [['--no-mmproj-offload', 1], ['--mmproj-device', 2]] as const) {
              const index = args.indexOf(flag); if (index >= 0) args.splice(index, count);
            }
          }
        }
        const child = this.platform.launch(path.join(this.root, assets.runtime.directory!, assets.runtime.server!), args);
        this.child = child; let tail = '', processError = '';
        child.stdout?.on('data', chunk => { tail = (tail + String(chunk)).slice(-2500); });
        child.stderr?.on('data', chunk => { tail = (tail + String(chunk)).slice(-2500); });
        child.once('error', error => { processError = error.message; });
        child.once('exit', code => { processError = `llama-server завершился (${code}). ${tail}`; if (this.child === child) { this.child = null; controller.abort(new Error(processError)); } });
        const deadline = Date.now() + 180000;
        while (true) {
          signal.throwIfAborted();
          if (processError) throw new Error(processError);
          try { await this.request('/health', AbortSignal.any([signal, AbortSignal.timeout(1000)])); break; } catch { signal.throwIfAborted(); }
          if (Date.now() > deadline) throw new Error(`Не удалось дождаться Gemma. ${tail}`);
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        const props = await this.request('/props', signal), params = props.default_generation_settings?.params;
        if (((!this.custom || this.custom.audio) && !props.modalities?.audio) || props.default_generation_settings?.n_ctx !== config.contextSize
            || params?.temperature !== 1 || params.top_k !== 64 || Math.abs(params.top_p - .95) > 1e-6 || Math.abs(params.min_p - .05) > 1e-6) throw new Error('Фактические параметры сервера не совпадают с Gemma config.');
        const template = await this.request('/apply-template', signal, { messages: [{ role: 'user', content: 'Тест' }] });
        if (typeof template.prompt !== 'string' || (!this.custom && template.prompt.includes('<|think|>') !== config.enableThinking)) throw new Error('Режим мышления в шаблоне Gemma не совпадает с выбранным.');
        loadMs = performance.now() - start; this.threads = input.threads;
        this.environment = { modelRepository: assets.model.repository, modelRevision: assets.model.revision,
          modelFiles: assets.model.files, runtimeVersion: assets.runtime.version, runtimeFiles: assets.runtime.files,
          modelLockSha256: config.modelLockSha256, runtimeLockSha256: config.runtimeLockSha256,
          effectiveSettings: params, modalities: props.modalities, contextSize: props.default_generation_settings.n_ctx,
          templateSha256: createHash('sha256').update(props.chat_template ?? '').digest('hex'),
          thinkingTemplateVerified: true, enableThinking: config.enableThinking, seed: config.seed,
          promptVersion: config.promptVersion, effectiveComputeType: 'CPU GGUF UD-Q4_K_XL + BF16 mmproj',
          audioPreprocessing: 'Native llama.cpp libmtmd audio input; original PCM WAV snapshot unchanged', sourceTransport: 'loopback HTTP base64 WAV' };
        if (this.dialogueBackend) this.environment = { ...this.environment,
          runtimeLockSha256: hashFileText(path.join(this.root, this.dialogueBackend === 'vulkan' ? 'ml/llama-vulkan-runtime-lock.json' : 'ml/llama-runtime-lock.json')),
          effectiveComputeType: this.dialogueBackend === 'vulkan' ? 'Vulkan0 GGUF + Vulkan0 BF16 mmproj (requested)' : 'CPU GGUF + CPU BF16 mmproj',
          dialogueBackend: this.dialogueBackend, promptVersion: 'custom-dialogue' };
        if (this.custom) this.environment = { ...this.environment, modelRepository: this.custom.model, modelLockSha256: null,
          effectiveComputeType: `${this.dialogueBackend} · GGUF`, thinkingTemplateVerified: false };
      }
      const signal = this.controller!.signal; signal.throwIfAborted(); phase('recognizing');
      const maxTokens = input.messages ? Math.min(input.maxTokens ?? dialogueMaxReplyTokens, Math.floor(config.contextSize / 2)) : config.maxTokens;
      const body = input.messages ? { ...gemmaRequest(config, audio), messages: input.messages, max_tokens: maxTokens } : gemmaRequest(config, audio);
      const start = performance.now(), response = await this.request('/v1/chat/completions', signal, body), elapsed = performance.now() - start;
      const parsed = parseGemmaResponse(response, input.messages ? config.contextSize : undefined);
      if (response.timings?.cache_n > 0 || response.usage?.prompt_tokens_details?.cached_tokens > 0) throw new Error('Gemma повторно использовала кэш промпта; такой прогон не сравнивается с полным replay.');
      return { text: parsed.text, modelLoadMs: loadMs, inferenceMs: elapsed, coldModel: cold, segments: [],
        environment: { ...this.environment,
          ...(input.messages ? { promptVersion: input.messages[0]?.role === 'system' && input.messages[0].content === dialoguePrompt ? dialoguePromptVersion : 'custom-dialogue',
            systemPromptSha256: createHash('sha256').update(JSON.stringify(input.messages.filter(message => message.role === 'system'))).digest('hex') } : {}),
          serverTimings: response.timings, usage: response.usage, reasoningCharacters: parsed.reasoningCharacters,
          finishReason: response.choices[0].finish_reason, effectiveRequestSettings: { temperature: 1, topP: .95, topK: 64, minP: .05, seed: 42, maxTokens, cachePrompt: false, reasoningFormat: 'deepseek', contextShift: false } } };
    } finally { this.busy = false; }
  }

  async chat(input: { requestId: string; audioPath?: string; sha256?: string; threads: 4 | 8; messages: ChatMessage[]; maxTokens?: number }, phase: (value: AsrStatus['phase']) => void) {
    if (this.dialogueBackend === undefined) throw new Error('Этот экземпляр Gemma предназначен для транскрипции.');
    try {
      const result = await this.transcribe(input, phase);
      if (!result.text) throw new Error('Gemma вернула пустой ответ.');
      return result;
    } catch (error) {
      if (error instanceof GemmaGenerationError) throw error;
      throw new GemmaGenerationError('generation', (error instanceof Error ? error.message : String(error))
        .replaceAll('частичная расшифровка не принята', 'частичный ответ не добавлен в диалог').replaceAll('расшифровка Gemma', 'реплика Gemma'));
    }
  }

  private stopServer() { this.controller?.abort(new Error('Процесс Gemma остановлен.')); this.controller = null; const child = this.child; this.child = null; child?.kill(); this.threads = null; }
  dispose() { this.disposed = true; this.stopServer(); }
}

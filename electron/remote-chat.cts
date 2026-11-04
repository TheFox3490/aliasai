import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { deepseekModelId, dialoguePrompt, dialoguePromptVersion } from '../shared/dialogue.js';
import type { ChatMessage, DialogueGenerationResult } from '../shared/dialogue.js';
import { deepseekProfile, generationSettings } from '../shared/model-profiles.js';
import type { ModelProfile } from '../shared/model-profiles.js';

type Credentials = { key: string; endpoint: string };
export class RemoteChatError extends Error {
  constructor(readonly kind: 'context' | 'generation', readonly details: string, model = 'DeepSeek') {
    super(kind === 'context' ? `Контекст модели ${model} переполнен. Начните новый диалог.`
      : `Не удалось получить ответ модели ${model}.`);
    this.name = 'RemoteChatError';
  }
}
export async function readRemoteCredentials(root: string): Promise<Credentials> {
  let text: string;
  try { text = await readFile(path.join(root, 'remote-api.txt'), 'utf8'); }
  catch { throw new RemoteChatError('generation', 'Не найден remote-api.txt: первая строка — ключ, вторая — HTTPS API endpoint.'); }
  const [key, base] = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim());
  if (!/^sk-\S+$/.test(key ?? '')) throw new RemoteChatError('generation', 'Некорректная первая строка remote-api.txt.');
  let url: URL;
  try { url = new URL(base); } catch { throw new RemoteChatError('generation', 'Некорректный API endpoint в remote-api.txt.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new RemoteChatError('generation', 'API endpoint должен быть HTTPS URL без credentials и query-параметров.');
  url.pathname = url.pathname.replace(/\/$/, '');
  if (!url.pathname.endsWith('/chat/completions')) url.pathname += '/chat/completions';
  return { key, endpoint: url.toString() };
}
export function remoteChatRequest(messages: ChatMessage[], profile = deepseekProfile, maxTokens?: number, independent = false) {
  if (!Array.isArray(messages) || !messages.length || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role)
    || (typeof m.content !== 'string' && !(profile.audio && m.role === 'user' && Array.isArray(m.content)
      && m.content.every(part => part.type === 'input_audio' && part.input_audio?.format === 'wav' && typeof part.input_audio.data === 'string'))))) {
    throw new RemoteChatError('generation', 'Remote API принимает только текстовые сообщения; аудио отправлять запрещено.');
  }
  const wire = messages.map(m => ({ role: m.role, content: m.content,
    ...(profile.reasoning === 'preserve' && m.role === 'assistant' && typeof m.reasoning_content === 'string' ? { reasoning_content: m.reasoning_content } : {}) }));
  const legacy = profile.model === deepseekModelId;
  const settings = generationSettings(profile, independent);
  const effort = settings.effort === 'omit' ? {} : legacy ? { reasoning: { effort: settings.effort } } : { reasoning_effort: settings.effort };
  return { model: profile.model, messages: wire, ...effort, ...(legacy ? { include_reasoning: settings.effort !== 'none' } : {}),
    max_tokens: maxTokens ?? settings.maxTokens,
    temperature: 1, ...(legacy ? { top_p: 1, seed: 42 } : {}), stream: false };
}
export function parseRemoteChatResponse(response: any, profile = deepseekProfile, maxTokens?: number) {
  if (profile.model === deepseekModelId && response?.model !== deepseekModelId) throw new RemoteChatError('generation', 'RouterAI вернул другую модель; результат не принят.');
  const choice = response?.choices?.[0], message = choice?.message;
  if (choice?.finish_reason !== 'stop') throw new RemoteChatError('generation', `Модель не завершила ответ (${choice?.finish_reason ?? 'нет результата'}). Частичный ответ не принят.${maxTokens ? ` Бюджет генерации: ${maxTokens} токенов.` : ''}`);
  if (message?.tool_calls?.length || typeof message?.content !== 'string' || !message.content.trim()) throw new RemoteChatError('generation', 'Ответ DeepSeek пустой или содержит неподдерживаемый вызов инструмента.');
  // RouterAI exposes provider reasoning as `reasoning`; DeepSeek history uses
  // precisely `reasoning_content`. Copy the original string without trimming.
  const field = typeof message.reasoning_content === 'string' ? 'reasoning_content' : typeof message.reasoning === 'string' ? 'reasoning' : null;
  if (!field && profile.reasoning === 'preserve') throw new RemoteChatError('generation', 'Провайдер не вернул reasoning_content/reasoning. Ответ не принят, чтобы не потерять thinking для следующего хода.');
  const reasoning_content = field ? message[field] as string : undefined;
  return { text: message.content.trim() as string, reasoning_content, reasoningSourceField: field };
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export class RouterChatEngine {
  private controller: AbortController | null = null;
  private disposed = false;
  private busy = false;
  constructor(private root: string, private transport: typeof fetch = fetch, private credentials = readRemoteCredentials,
    private profile = deepseekProfile, private updateTuning?: (profile: ModelProfile) => ModelProfile) {}
  async chat(input: { requestId: string; messages: ChatMessage[]; maxTokens?: number; independent?: boolean }, phase: (phase: string) => void): Promise<DialogueGenerationResult> {
    if (this.disposed) throw new RemoteChatError('generation', 'Remote engine остановлен.');
    if (this.busy) throw new RemoteChatError('generation', 'Уже выполняется запрос DeepSeek.');
    this.busy = true; const controller = new AbortController(); this.controller = controller;
    let key = '';
    const redact = (text: string) => (key ? text.split(key).join('[REDACTED]') : text).replace(/Bearer[ \t]+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [REDACTED]');
    try {
      const profile = this.updateTuning?.(this.profile) ?? this.profile;
      const body = remoteChatRequest(input.messages, profile, input.maxTokens, input.independent), config = await this.credentials(this.root); key = config.key;
      controller.signal.throwIfAborted(); phase('generating'); const started = performance.now();
      const response = await this.transport(config.endpoint, { method: 'POST', headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]) });
      const text = redact(await response.text()); controller.signal.throwIfAborted();
      if (text.length > 4_000_000) throw new RemoteChatError('generation', 'Слишком большой ответ RouterAI.');
      if (!response.ok) throw new RemoteChatError(/context_length|exceed_context|context.{0,80}(?:exceed|long|large)|maximum context|token limit/i.test(text) ? 'context' : 'generation', `RouterAI HTTP ${response.status}: ${text.slice(0, 1000)}`);
      let raw: any;
      try { raw = JSON.parse(text); } catch { throw new RemoteChatError('generation', 'RouterAI вернул некорректный JSON.'); }
      const parsed = parseRemoteChatResponse(raw, input.independent ? { ...this.profile, reasoning: 'none' } : this.profile, body.max_tokens);
      const history = body.messages.filter(m => m.role === 'assistant' && m.reasoning_content !== undefined);
      return { text: parsed.text, reasoning_content: parsed.reasoning_content, modelLoadMs: 0, inferenceMs: performance.now() - started, coldModel: false, segments: [],
        environment: { service: this.profile.model === deepseekModelId ? 'RouterAI' : 'OpenAI-compatible', modelId: this.profile.model, returnedModel: raw.model, upstreamProvider: raw.provider ?? null,
          endpoint: new URL(config.endpoint).origin + new URL(config.endpoint).pathname, responseId: raw.id ?? null,
          contextSize: this.profile.contextSize, promptVersion: input.messages[0]?.content === dialoguePrompt ? dialoguePromptVersion : 'custom-dialogue',
          systemPromptSha256: digest(JSON.stringify(input.messages.filter(m => m.role === 'system'))),
          sourceTransport: this.profile.audio ? 'HTTP JSON; audio capable' : 'HTTPS JSON; ASR text only; no WAV', finishReason: 'stop', usage: raw.usage ?? {},
          reasoningSourceField: parsed.reasoningSourceField, reasoningCharacters: parsed.reasoning_content?.length ?? 0,
          reasoningSha256: parsed.reasoning_content === undefined ? null : digest(parsed.reasoning_content), reasoningInputMessages: history.length,
          reasoningInputHashes: history.map(m => digest(m.reasoning_content!)),
          effectiveRequestSettings: { model: body.model, reasoning: body.reasoning, reasoningEffort: body.reasoning_effort,
            includeReasoning: body.include_reasoning, maxTokens: body.max_tokens,
            temperature: 1, topP: body.top_p, seed: body.seed, stream: false, reasoningHistoryField: 'reasoning_content', historyPolicy: 'all-completed-turns' } } };
    } catch (error) {
      const label = this.profile.model === deepseekModelId ? 'DeepSeek' : this.profile.name;
      if (error instanceof RemoteChatError) throw new RemoteChatError(error.kind, redact(error.details), label);
      throw new RemoteChatError('generation', redact(error instanceof Error ? error.message : String(error)), label);
    } finally { this.busy = false; if (this.controller === controller) this.controller = null; }
  }
  dispose() { this.disposed = true; this.controller?.abort(new Error('Remote engine остановлен.')); }
}

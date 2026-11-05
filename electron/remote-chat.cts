import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { dialoguePrompt, dialoguePromptVersion } from '../shared/dialogue.js';
import type { ChatMessage, DialogueGenerationResult } from '../shared/dialogue.js';
import { generationSettings } from '../shared/model-profiles.js';
import type { ModelProfile } from '../shared/model-profiles.js';

type Credentials = { key: string; endpoint: string };
export class RemoteChatError extends Error {
  constructor(readonly kind: 'context' | 'generation', readonly details: string, model = 'собеседника') {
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
export function remoteChatRequest(messages: ChatMessage[], profile: ModelProfile, maxTokens?: number, independent = false) {
  if (!Array.isArray(messages) || !messages.length || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role)
    || (typeof m.content !== 'string' && !(profile.audio && m.role === 'user' && Array.isArray(m.content)
      && m.content.every(part => part.type === 'input_audio' && part.input_audio?.format === 'wav' && typeof part.input_audio.data === 'string'))))) {
    throw new RemoteChatError('generation', 'Некорректное сообщение или профиль не принимает аудио.');
  }
  const replay = independent ? undefined : profile.reasoningReplay;
  const wire = messages.map(m => {
    const value = replay === 'reasoning_details' ? m.reasoning_details : m.reasoning_content;
    return { role: m.role, content: m.content, ...(replay && m.role === 'assistant' && value !== undefined ? { [replay]: value } : {}) };
  });
  const settings = generationSettings(profile, independent);
  const effort = thinkingOptions(profile.thinkingFormat, settings.effort, replay !== undefined);
  return { model: profile.model, messages: wire, ...effort,
    max_tokens: maxTokens ?? settings.maxTokens,
    temperature: 1, stream: false };
}

function thinkingOptions(format: ModelProfile['thinkingFormat'], effort: ReturnType<typeof generationSettings>['effort'], preserve: boolean): {
  reasoning_effort?: string; reasoning?: { effort: string }; thinking?: { type: 'enabled' | 'disabled' };
  chat_template_kwargs?: { enable_thinking?: boolean; preserve_thinking?: boolean };
} {
  const template = format === 'template' || format === 'qwen-template';
  const explicit = effort !== 'omit';
  if (template) {
    const kwargs = { ...(explicit ? { enable_thinking: effort !== 'none' } : {}),
      ...(format === 'qwen-template' && preserve ? { preserve_thinking: true } : {}) };
    return { ...(Object.keys(kwargs).length ? { chat_template_kwargs: kwargs } : {}),
      ...(format === 'qwen-template' && explicit && effort !== 'on' && effort !== 'none' ? { reasoning_effort: effort } : {}) };
  }
  if (!explicit) return {};
  if (format === 'nested') return { reasoning: { effort } };
  if (format === 'deepseek') return { thinking: { type: effort === 'none' ? 'disabled' : 'enabled' }, ...(effort !== 'none' ? { reasoning_effort: effort } : {}) };
  return { reasoning_effort: effort };
}

export function parseRemoteChatResponse(response: any, maxTokens?: number) {
  const choice = response?.choices?.[0], message = choice?.message;
  if (choice?.finish_reason !== 'stop') throw new RemoteChatError('generation', `Модель не завершила ответ (${choice?.finish_reason ?? 'нет результата'}). Частичный ответ не принят.${maxTokens ? ` Бюджет генерации: ${maxTokens} токенов.` : ''}`);
  if (message?.tool_calls?.length || typeof message?.content !== 'string' || !message.content.trim()) throw new RemoteChatError('generation', 'Ответ модели пустой или содержит неподдерживаемый вызов инструмента.');
  const field = typeof message.reasoning_content === 'string' ? 'reasoning_content' : typeof message.reasoning === 'string' ? 'reasoning' : null;
  const reasoning_content = field ? message[field] as string : undefined;
  const reasoning_details: unknown[] | undefined = Array.isArray(message.reasoning_details) ? message.reasoning_details : undefined;
  return { text: message.content.trim() as string, reasoning_content, reasoning_details, reasoningSourceField: field ?? (reasoning_details ? 'reasoning_details' : null) };
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export class HttpChatEngine {
  private controller: AbortController | null = null;
  private disposed = false;
  private busy = false;
  constructor(private profile: ModelProfile, private credentials: () => Promise<Credentials>, private transport: typeof fetch = fetch,
    private updateTuning?: (profile: ModelProfile) => ModelProfile) {}
  async chat(input: { requestId: string; messages: ChatMessage[]; maxTokens?: number; independent?: boolean }, phase: (phase: string) => void): Promise<DialogueGenerationResult> {
    if (this.disposed) throw new RemoteChatError('generation', 'Remote engine остановлен.');
    if (this.busy) throw new RemoteChatError('generation', 'Уже выполняется запрос собеседника.');
    this.busy = true; const controller = new AbortController(); this.controller = controller;
    let key = '';
    const redact = (text: string) => (key ? text.split(key).join('[REDACTED]') : text).replace(/Bearer[ \t]+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [REDACTED]');
    try {
      const profile = this.updateTuning?.(this.profile) ?? this.profile;
      const body = remoteChatRequest(input.messages, profile, input.maxTokens, input.independent), config = await this.credentials(); key = config.key;
      controller.signal.throwIfAborted(); phase('generating'); const started = performance.now();
      const response = await this.transport(config.endpoint, { method: 'POST', headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]) });
      const text = redact(await response.text()); controller.signal.throwIfAborted();
      if (text.length > 4_000_000) throw new RemoteChatError('generation', 'Слишком большой ответ модели.');
      if (!response.ok) throw new RemoteChatError(/context_length|exceed_context|context.{0,80}(?:exceed|long|large)|maximum context|token limit/i.test(text) ? 'context' : 'generation', `HTTP ${response.status}: ${text.slice(0, 1000)}`);
      let raw: any;
      try { raw = JSON.parse(text); } catch { throw new RemoteChatError('generation', 'Сервер модели вернул некорректный JSON.'); }
      const parsed = parseRemoteChatResponse(raw, body.max_tokens);
      const replay = input.independent ? undefined : profile.reasoningReplay;
      const history = replay ? body.messages.flatMap(message => {
        const value = (message as Record<string, unknown>)[replay];
        return value === undefined ? [] : [typeof value === 'string' ? value : JSON.stringify(value)];
      }) : [];
      return { text: parsed.text, reasoning_content: parsed.reasoning_content, reasoning_details: parsed.reasoning_details, modelLoadMs: 0, inferenceMs: performance.now() - started, coldModel: false, segments: [],
        environment: { service: new URL(config.endpoint).host, modelId: profile.model, returnedModel: raw.model, upstreamProvider: raw.provider ?? null,
          endpoint: new URL(config.endpoint).origin + new URL(config.endpoint).pathname, responseId: raw.id ?? null,
          contextSize: this.profile.contextSize, promptVersion: input.messages[0]?.content === dialoguePrompt ? dialoguePromptVersion : 'custom-dialogue',
          systemPromptSha256: digest(JSON.stringify(input.messages.filter(m => m.role === 'system'))),
          sourceTransport: this.profile.audio ? 'HTTP JSON; audio capable' : 'HTTPS JSON; ASR text only; no WAV', finishReason: 'stop', usage: raw.usage ?? {},
          reasoningSourceField: parsed.reasoningSourceField, reasoningCharacters: parsed.reasoning_content?.length ?? 0,
          reasoningSha256: parsed.reasoning_content === undefined ? null : digest(parsed.reasoning_content), reasoningInputMessages: history.length,
          reasoningInputHashes: history.map(digest),
          effectiveRequestSettings: { model: body.model, reasoning: body.reasoning, reasoningEffort: body.reasoning_effort,
            thinking: body.thinking, chatTemplate: body.chat_template_kwargs, maxTokens: body.max_tokens,
            temperature: 1, stream: false, reasoningHistoryField: replay ?? null, historyPolicy: 'all-completed-turns' } } };
    } catch (error) {
      const label = this.profile.name;
      if (error instanceof RemoteChatError) throw new RemoteChatError(error.kind, redact(error.details), label);
      throw new RemoteChatError('generation', redact(error instanceof Error ? error.message : String(error)), label);
    } finally { this.busy = false; if (this.controller === controller) this.controller = null; }
  }
  dispose() { this.disposed = true; this.controller?.abort(new Error('Remote engine остановлен.')); }
}

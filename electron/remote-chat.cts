import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { deepseekContextSize, deepseekModelId, dialoguePrompt, dialoguePromptVersion } from '../shared/dialogue.js';
import type { ChatMessage, DialogueGenerationResult } from '../shared/dialogue.js';

type Credentials = { key: string; endpoint: string };
export class RemoteChatError extends Error {
  constructor(readonly kind: 'context' | 'generation', readonly details: string) {
    super(kind === 'context' ? 'Контекст DeepSeek переполнен. История и запись сохранены; начните новый диалог.'
      : 'Не удалось получить ответ DeepSeek. Запись и история сохранены; подробности доступны ниже.');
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
export function remoteChatRequest(messages: ChatMessage[]) {
  if (!Array.isArray(messages) || !messages.length || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')) {
    throw new RemoteChatError('generation', 'Remote API принимает только текстовые сообщения; аудио отправлять запрещено.');
  }
  const wire = messages.map(m => ({ role: m.role, content: m.content,
    ...(m.role === 'assistant' && typeof m.reasoning_content === 'string' ? { reasoning_content: m.reasoning_content } : {}) }));
  return { model: deepseekModelId, messages: wire, reasoning: { effort: 'high' }, include_reasoning: true,
    max_tokens: 4096, temperature: 1, top_p: 1, seed: 42, stream: false };
}
export function parseRemoteChatResponse(response: any) {
  if (response?.model !== deepseekModelId) throw new RemoteChatError('generation', 'RouterAI вернул другую модель; результат не принят.');
  const choice = response?.choices?.[0], message = choice?.message;
  if (choice?.finish_reason !== 'stop') throw new RemoteChatError('generation', `DeepSeek не завершил ответ (${choice?.finish_reason ?? 'нет результата'}); частичный ответ не принят. Бюджет4096 включает reasoning.`);
  if (message?.tool_calls?.length || typeof message?.content !== 'string' || !message.content.trim()) throw new RemoteChatError('generation', 'Ответ DeepSeek пустой или содержит неподдерживаемый вызов инструмента.');
  // RouterAI exposes provider reasoning as `reasoning`; DeepSeek history uses
  // precisely `reasoning_content`. Copy the original string without trimming.
  const field = typeof message.reasoning_content === 'string' ? 'reasoning_content' : typeof message.reasoning === 'string' ? 'reasoning' : null;
  if (!field) throw new RemoteChatError('generation', 'Провайдер не вернул reasoning_content/reasoning. Ответ не принят, чтобы не потерять thinking для следующего хода.');
  const reasoning_content = message[field] as string;
  return { text: message.content.trim() as string, reasoning_content, reasoningSourceField: field };
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export class RouterChatEngine {
  private controller: AbortController | null = null;
  private disposed = false;
  private busy = false;
  constructor(private root: string, private transport: typeof fetch = fetch, private credentials = readRemoteCredentials) {}
  async chat(input: { requestId: string; messages: ChatMessage[] }, phase: (phase: string) => void): Promise<DialogueGenerationResult> {
    if (this.disposed) throw new RemoteChatError('generation', 'Remote engine остановлен.');
    if (this.busy) throw new RemoteChatError('generation', 'Уже выполняется запрос DeepSeek.');
    this.busy = true; const controller = new AbortController(); this.controller = controller;
    let key = '';
    const redact = (text: string) => (key ? text.split(key).join('[REDACTED]') : text).replace(/Bearer[ \t]+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [REDACTED]');
    try {
      const body = remoteChatRequest(input.messages), config = await this.credentials(this.root); key = config.key;
      controller.signal.throwIfAborted(); phase('generating'); const started = performance.now();
      const response = await this.transport(config.endpoint, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]) });
      const text = redact(await response.text()); controller.signal.throwIfAborted();
      if (text.length > 4_000_000) throw new RemoteChatError('generation', 'Слишком большой ответ RouterAI.');
      if (!response.ok) throw new RemoteChatError(/context_length|exceed_context|context.{0,80}(?:exceed|long|large)|maximum context|token limit/i.test(text) ? 'context' : 'generation', `RouterAI HTTP ${response.status}: ${text.slice(0, 1000)}`);
      let raw: any;
      try { raw = JSON.parse(text); } catch { throw new RemoteChatError('generation', 'RouterAI вернул некорректный JSON.'); }
      const parsed = parseRemoteChatResponse(raw);
      const history = body.messages.filter(m => m.role === 'assistant' && m.reasoning_content !== undefined);
      return { text: parsed.text, reasoning_content: parsed.reasoning_content, modelLoadMs: 0, inferenceMs: performance.now() - started, coldModel: false, segments: [],
        environment: { service: 'RouterAI', modelId: deepseekModelId, returnedModel: raw.model, upstreamProvider: raw.provider ?? null,
          endpoint: new URL(config.endpoint).origin + new URL(config.endpoint).pathname, responseId: raw.id ?? null,
          contextSize: deepseekContextSize, promptVersion: input.messages[0]?.content === dialoguePrompt ? dialoguePromptVersion : 'custom-dialogue',
          systemPromptSha256: digest(JSON.stringify(input.messages.filter(m => m.role === 'system'))),
          sourceTransport: 'HTTPS JSON; ASR text only; no WAV', finishReason: 'stop', usage: raw.usage ?? {},
          reasoningSourceField: parsed.reasoningSourceField, reasoningCharacters: parsed.reasoning_content.length,
          reasoningSha256: digest(parsed.reasoning_content), reasoningInputMessages: history.length,
          reasoningInputHashes: history.map(m => digest(m.reasoning_content!)),
          effectiveRequestSettings: { model: body.model, reasoning: body.reasoning, includeReasoning: true, maxTokens: 4096,
            temperature: 1, topP: 1, seed: 42, stream: false, reasoningHistoryField: 'reasoning_content', historyPolicy: 'all-completed-turns' } } };
    } catch (error) {
      if (error instanceof RemoteChatError) throw new RemoteChatError(error.kind, redact(error.details));
      throw new RemoteChatError('generation', redact(error instanceof Error ? error.message : String(error)));
    } finally { this.busy = false; if (this.controller === controller) this.controller = null; }
  }
  dispose() { this.disposed = true; this.controller?.abort(new Error('Remote engine остановлен.')); }
}

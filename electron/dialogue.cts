import type { AsrEngine } from './asr.cjs';
import { PythonAsrEngine } from './asr.cjs';
import { GemmaGenerationError, LlamaServerEngine } from './llama.cjs';
import { RemoteChatError, RouterChatEngine } from './remote-chat.cjs';
import type { AsrResult } from '../shared/asr.js';
import type { ChatMessage, DialogueAsr, DialogueConfig, DialogueGenerationResult, DialogueSend, DialogueStatus, DialogueTurn, JudgeDecision } from '../shared/dialogue.js';
import { dialoguePrompt, dialoguePromptVersion, dialogueTokenLimit, isRemoteDialogue, preservesDialogueReasoning } from '../shared/dialogue.js';
import { DialogueStore } from './dialogue-store.cjs';
import { captureAudioIssue } from '../shared/wav.js';

export interface Judge { evaluate(input: { transcript: string; signal: AbortSignal }): Promise<JudgeDecision> }
export interface SpeechSynthesizer { speak(text: string, signal: AbortSignal, config: DialogueConfig): Promise<'disabled' | NonNullable<DialogueTurn['synthesis']>>; stop(): void }
export class NullJudge implements Judge {
  async evaluate({ signal }: { transcript: string; signal: AbortSignal }): Promise<JudgeDecision> { signal.throwIfAborted(); return { allow: true, status: 'skipped', reason: 'Судья отключён — пропущено без проверки.' }; }
}
export class NullTts implements SpeechSynthesizer {
  async speak(_text: string, signal: AbortSignal): Promise<'disabled'> { signal.throwIfAborted(); return 'disabled'; }
  stop() {}
}
interface ChatEngine {
  chat(input: { requestId: string; audioPath: string; sha256: string; threads: 4 | 8; messages: ChatMessage[] }, phase: (value: string) => void): Promise<DialogueGenerationResult>;
  dispose(): void;
}
type Job = { dialogueId: string; turn: DialogueTurn | null; controller: AbortController; phase: DialogueStatus['phase']; done: Promise<void>; timer?: ReturnType<typeof setTimeout> };
class DialogueTimeoutError extends Error {}

export class ConversationController {
  private active: Job | null = null;
  private asr: AsrEngine | null = null;
  private chatEngine: ChatEngine | null = null;
  private residentConfig = '';
  constructor(readonly store: DialogueStore, private root: string,
    private factories: { asr: (model: DialogueAsr) => AsrEngine; chat: (config: DialogueConfig) => ChatEngine } = { asr: (model: DialogueAsr): AsrEngine => new PythonAsrEngine(root, model),
      chat: (config: DialogueConfig): ChatEngine => isRemoteDialogue(config) ? new RouterChatEngine(root) : new LlamaServerEngine(root, 'gemma4-e4b-no-thinking', undefined, config.backend) },
    private judge: Judge = new NullJudge(), private tts: SpeechSynthesizer = new NullTts(), private timeoutMs = 240_000) {}

  status(): DialogueStatus { return { busy: !!this.active, dialogueId: this.active?.dialogueId ?? null, turnId: this.active?.turn?.id ?? null, phase: this.active?.phase ?? 'idle' }; }
  send(request: DialogueSend): Promise<void> {
    if (this.active) throw new Error('Дождитесь ответа или остановите текущий ход.');
    const dialogue = this.store.get(request?.dialogueId);
    const issue = captureAudioIssue(request.wav);
    if (issue) throw new Error(issue);
    const job: Job = { dialogueId: dialogue.id, turn: null, controller: new AbortController(), phase: 'saving', done: Promise.resolve() };
    this.active = job;
    job.timer = setTimeout(() => this.abort(new DialogueTimeoutError(`Превышено время ожидания ответа (${this.timeoutMs / 1000} с). Запись и история сохранены.`)), this.timeoutMs);
    job.done = this.run(job, request).finally(() => { clearTimeout(job.timer); if (this.active === job) this.active = null; });
    return job.done;
  }
  private async run(job: Job, request: DialogueSend) {
    const { signal } = job.controller, started = performance.now();
    try {
      const turn = await this.store.add(request); job.turn = turn; signal.throwIfAborted();
      const dialogue = this.store.get(job.dialogueId), config = dialogue.config;
      const { speech: _speech, ...modelConfig } = config;
      const configKey = JSON.stringify(modelConfig);
      if (configKey !== this.residentConfig) { this.release(); this.residentConfig = configKey; }
      const source = await this.store.audio(dialogue.id, turn.id); signal.throwIfAborted();
      turn.environment = { sourceSha256: source.sha256, prompt: dialoguePrompt, promptVersion: dialoguePromptVersion, config };
      this.store.update(turn);
      const history = dialogue.turns.filter(item => item.status === 'completed');
      const messages: ChatMessage[] = [{ role: 'system', content: dialoguePrompt }];
      for (const previous of history) {
        const content = config.mode === 'asr' ? previous.transcript : [{ type: 'input_audio' as const, input_audio: { data: (await this.store.audio(dialogue.id, previous.id)).bytes.toString('base64'), format: 'wav' as const } }];
        const assistant: ChatMessage = { role: 'assistant', content: previous.reply };
        if (preservesDialogueReasoning(config)) {
          if (typeof previous.reasoning_content !== 'string') throw new RemoteChatError('generation', 'В завершённой истории DeepSeek отсутствует сохранённый reasoning_content. Начните новый диалог; thinking не будет отброшен незаметно.');
          assistant.reasoning_content = previous.reasoning_content;
        }
        messages.push({ role: 'user', content }, assistant);
      }
      signal.throwIfAborted();
      turn.environment.contextTurnIds = history.map(item => item.id);
      turn.environment.historyPolicy = 'all-completed-turns';
      job.phase = 'preparing';
      this.asr ??= this.factories.asr(config.asr);
      const input = { requestId: turn.id, audioPath: source.audioPath, sha256: source.sha256, threads: config.threads };
      const recognition = this.asr.transcribe(input, () => {}).then(result => {
        signal.throwIfAborted(); turn.transcript = result.text; turn.timing.asrMs = result.modelLoadMs + result.inferenceMs;
        turn.environment.asr = result.environment; this.store.update(turn); return result.text;
      });
      const judgement = recognition.then(async transcript => {
        const decision = await this.judge.evaluate({ transcript, signal }); signal.throwIfAborted();
        if (!decision || typeof decision.allow !== 'boolean' || !['checked', 'skipped'].includes(decision.status)
            || typeof decision.reason !== 'string' || decision.reason.length > 4000) throw new Error('Судья вернул некорректный результат.');
        turn.judge = decision; this.store.update(turn);
        if (!decision.allow) { this.chatEngine?.dispose(); this.chatEngine = null; }
        return decision;
      });
      // Register rejection handlers before starting the parallel branch.
      void judgement.catch(() => {});
      const generate = async () => {
        signal.throwIfAborted(); this.chatEngine ??= this.factories.chat(config); job.phase = 'generating';
        try { return await this.chatEngine.chat({ ...input, messages }, () => {}); }
        catch (error) {
          if (error instanceof GemmaGenerationError || error instanceof RemoteChatError) throw error;
          const details = String(error instanceof Error ? error.message : error);
          throw isRemoteDialogue(config) ? new RemoteChatError('generation', details) : new GemmaGenerationError('generation', details);
        }
      };
      let result: DialogueGenerationResult;
      if (config.mode === 'asr') {
        const decision = await judgement; signal.throwIfAborted();
        if (!decision.allow) { turn.status = 'blocked'; turn.error = decision.reason; return; }
        if (!turn.transcript.trim()) throw new Error('ASR не распознал речь. Попробуйте ещё раз.');
        messages.push({ role: 'user', content: turn.transcript });
        result = await generate();
      } else {
        messages.push({ role: 'user', content: [{ type: 'input_audio', input_audio: { data: source.bytes.toString('base64'), format: 'wav' } }] });
        const generation = generate().then(result => { if (!signal.aborted && !turn.judge) job.phase = 'judging'; return result; }); void generation.catch(() => {});
        // No text/audio becomes visible before the independent judge allows it.
        const decision = await Promise.race([judgement, generation.then(() => judgement)]); signal.throwIfAborted();
        if (!decision.allow) { await generation.catch(() => {}); turn.status = 'blocked'; turn.error = decision.reason; return; }
        job.phase = 'generating'; result = await generation;
      }
      signal.throwIfAborted();
      if (preservesDialogueReasoning(config)) {
        if (typeof result.reasoning_content !== 'string') throw new RemoteChatError('generation', 'DeepSeek не вернул reasoning_content; ответ не принят.');
        turn.reasoning_content = result.reasoning_content;
      }
      turn.reply = result.text; turn.timing.modelLoadMs = result.modelLoadMs; turn.timing.generationMs = result.inferenceMs;
      turn.environment[isRemoteDialogue(config) ? 'remote' : 'gemma'] = result.environment;
      const usage = result.environment.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      if (Number.isInteger(usage?.prompt_tokens) && Number.isInteger(usage?.completion_tokens)
          && usage!.prompt_tokens! >= 0 && usage!.completion_tokens! >= 0) {
        turn.tokens = { input: usage!.prompt_tokens!, output: usage!.completion_tokens!, limit: dialogueTokenLimit(config) };
      }
      turn.status = 'completed'; this.store.update(turn);
      if (config.speech?.model && config.speech.model !== 'off') job.phase = 'speaking';
      try {
        const spoken = await this.tts.speak(result.text, signal, config);
        if (spoken === 'disabled') turn.tts = 'disabled';
        else { turn.synthesis = spoken; turn.tts = 'ready'; }
      } catch (error) {
        turn.tts = 'failed'; turn.speechError = signal.aborted ? 'Озвучка остановлена.' : (error instanceof Error ? error.message : String(error));
      }
    } catch (error) {
      // Abort the sibling branch too; never publish its late result.
      if (!signal.aborted) job.controller.abort(error);
      this.release();
      if (!job.turn) throw error;
      job.turn.reply = ''; job.turn.status = signal.reason === 'user' ? 'cancelled' : 'failed';
      delete job.turn.reasoning_content;
      const reason = signal.reason instanceof Error ? signal.reason : error;
      job.turn.error = signal.reason === 'user' ? 'Ответ остановлен.' : (reason instanceof Error ? reason.message : String(reason));
      if (signal.reason !== 'user') job.turn.failure = { kind: reason instanceof GemmaGenerationError || reason instanceof RemoteChatError ? reason.kind : reason instanceof DialogueTimeoutError ? 'timeout' : 'processing',
        details: reason instanceof GemmaGenerationError || reason instanceof RemoteChatError ? reason.details : job.turn.error };
    } finally {
      if (job.turn) { job.turn.timing.totalMs = performance.now() - started; this.store.update(job.turn); }
    }
  }
  private abort(reason: unknown) { this.active?.controller.abort(reason); this.release(); }
  async cancel() { this.abort('user'); await this.active?.done.catch(() => {}); }
  release() { this.asr?.dispose(); this.asr = null; this.chatEngine?.dispose(); this.chatEngine = null; this.tts.stop(); this.residentConfig = ''; }
  async dispose() { await this.cancel(); this.release(); }
}

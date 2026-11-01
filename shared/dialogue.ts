import type { AsrModel } from './asr.js';
import type { RecordingMetadata } from './recording.js';

export type DialogueAsr = Exclude<AsrModel, 'gemma4-e4b-no-thinking' | 'gemma4-e4b-thinking'>;
export interface DialogueConfig { mode: 'asr' | 'audio'; asr: DialogueAsr; backend: 'cpu' | 'vulkan'; threads: 4 | 8 }
export const defaultDialogueConfig: DialogueConfig = { mode: 'audio', asr: 'gigaam-v3-ctc', backend: 'vulkan', threads: 8 };
export interface JudgeDecision { allow: boolean; status: 'skipped' | 'checked'; reason: string }
export interface DialogueTurn {
  id: string; createdAt: string; status: 'pending' | 'completed' | 'blocked' | 'failed' | 'cancelled' | 'interrupted';
  audioId: string; durationSeconds: number; transcript: string; reply: string; error: string;
  judge: JudgeDecision | null; tts: 'disabled' | null;
  timing: { totalMs?: number; asrMs?: number; modelLoadMs?: number; generationMs?: number };
  environment: Record<string, unknown>;
  failure?: { kind: 'context' | 'generation' | 'timeout' | 'processing'; details: string };
  tokens?: { input: number; output: number; limit: number };
}
export interface DialogueSummary { id: string; createdAt: string; config: DialogueConfig; count: number }
export interface Dialogue extends DialogueSummary { turns: DialogueTurn[] }
export interface DialogueStatus {
  busy: boolean; dialogueId: string | null; turnId: string | null;
  phase: 'idle' | 'saving' | 'preparing' | 'generating' | 'judging';
}
export interface DialogueSend { dialogueId: string; wav: Uint8Array; metadata: RecordingMetadata }
export type ChatMessage = { role: 'system' | 'assistant' | 'user'; content: string | { type: 'input_audio'; input_audio: { data: string; format: 'wav' } }[] };
export const dialogueContextSize = 65536;
export const dialogueMaxReplyTokens = 512;
export const dialoguePromptVersion = 'ru-alias-dialogue-v2';
export const dialoguePrompt = [
  'Ты — русскоязычный собеседник. С человеком можно свободно разговаривать и играть в Alias.',
  'В Alias роли постоянны: человек загадывает и объясняет слово, ты угадываешь. Карточка тебе неизвестна. По объяснению предложи конкретное слово или словосочетание, подходящее ко всем услышанным признакам. Если данных мало — коротко уточни, о ком или о чём речь. По новым подсказкам меняй догадку; после «нет» ищи другой вариант, а подтверждение оставь человеку. На «давай играть» предложи человеку начать объяснение. Вопрос «что это?» после игрового описания означает просьбу угадать, а не прочитать лекцию.',
  'Обычные вопросы и разговор тоже разрешены. Когда человек прямо просит объяснить уже названное понятие, объясни его. Если он хочет поболтать или спрашивает, почему ты так решила, ответь по существу. Возвращайся к угадыванию по следующему объяснению.',
  'Отвечай естественно и обычно коротко, без обязательного шаблона, пересказа, разметки и эмодзи. Не приписывай себе подтверждение от человека. Если реплика непонятна, попроси повторить. Судейство и очки здесь не твоя задача.',
].join('\n\n');
export function validateDialogueConfig(value: DialogueConfig) {
  if (!value || !['audio', 'asr'].includes(value.mode) || !['cpu', 'vulkan'].includes(value.backend)
      || !['whisper-small', 'gigaam-v3-ctc', 'qwen3-asr-0.6b'].includes(value.asr) || ![4, 8].includes(value.threads)) throw new Error('Некорректные настройки диалога.');
}

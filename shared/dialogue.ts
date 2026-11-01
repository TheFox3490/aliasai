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
}
export interface DialogueSummary { id: string; createdAt: string; config: DialogueConfig; count: number }
export interface Dialogue extends DialogueSummary { turns: DialogueTurn[] }
export interface DialogueStatus {
  busy: boolean; dialogueId: string | null; turnId: string | null;
  phase: 'idle' | 'saving' | 'preparing' | 'generating' | 'judging';
}
export interface DialogueSend { dialogueId: string; wav: Uint8Array; metadata: RecordingMetadata }
export type ChatMessage = { role: 'system' | 'assistant' | 'user'; content: string | { type: 'input_audio'; input_audio: { data: string; format: 'wav' } }[] };
export const dialogueContextTurns = 6;
export const dialoguePrompt = 'Ты — дружелюбный русскоязычный собеседник и партнёр по игре Alias. Отвечай на содержание реплик, учитывая разговор. Когда человек объясняет слово, предлагай догадки и при необходимости уточняй. На обычные вопросы отвечай свободно. Не превращай обращения в расшифровку и не требуй карточку для разговора. Обычно отвечай кратко, подробнее — по просьбе человека.';
export function validateDialogueConfig(value: DialogueConfig) {
  if (!value || !['audio', 'asr'].includes(value.mode) || !['cpu', 'vulkan'].includes(value.backend)
      || !['whisper-small', 'gigaam-v3-ctc', 'qwen3-asr-0.6b'].includes(value.asr) || ![4, 8].includes(value.threads)) throw new Error('Некорректные настройки диалога.');
}

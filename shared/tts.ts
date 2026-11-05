import { isAudioProfileId } from './model-profiles.js';
import type { AudioProfileId } from './model-profiles.js';
export const qwenTtsModel = 'qwen3-tts-0.6b-customvoice';
export const qwenTtsVoices = ['aiden', 'ryan', 'serena', 'vivian', 'uncle_fu', 'dylan', 'eric', 'ono_anna', 'sohee'] as const;
export const sileroTtsVoices = ['eugene', 'xenia', 'aidar', 'baya', 'kseniya'] as const;
export type TtsVoice = typeof qwenTtsVoices[number] | typeof sileroTtsVoices[number];
export interface SynthesisRequest { requestId: string; text: string; voice: TtsVoice; language: 'Russian'; threads: 4 | 8; seed: number }
export type SynthesisPhase = 'loading' | 'synthesizing' | 'saving';
export interface SynthesisResult {
  requestId: string; audioPath: string; sha256: string; wav: Uint8Array; sampleRate: number; durationSeconds: number;
  timing: { readyMs: number; modelLoadMs: number; synthesisMs: number; saveMs: number; totalMs: number; realTimeFactor: number };
  coldModel: boolean; environment: Record<string, unknown>;
}
export interface SynthesisEngine {
  synthesize(request: SynthesisRequest, options?: { signal?: AbortSignal; phase?: (phase: SynthesisPhase) => void }): Promise<SynthesisResult>;
  dispose(): void;
}

export const synthesisModels = {
  silero: { label: 'Silero v5.6 · CPU', voices: sileroTtsVoices, latin: 'cyrillic' },
  qwen: { label: 'Qwen 0.6B · Vulkan', voices: ['aiden'], latin: 'preserve' },
  moss: { label: 'MOSS-TTS-Nano · CPU', voices: ['Ava', 'Adam'], latin: 'preserve' },
  omni: { label: 'OmniVoice · Vulkan', voices: ['reference'], latin: 'preserve' },
  cosy: { label: 'CosyVoice 3 · Vulkan', voices: ['reference'], latin: 'preserve' },
} as const;
export type SynthesisModel = keyof typeof synthesisModels | AudioProfileId;
export const synthesisLabel = (id: SynthesisModel) => isAudioProfileId(id) ? id : synthesisModels[id]?.label ?? id;
export type LatinPolicy = 'preserve' | 'cyrillic';
export type NormalizationConfig = { method: 'none' | 'rules' | 'llm'; latin: LatinPolicy; profileId?: string };
export type NormalizedText = { text: string; elapsedMs: number; config: NormalizationConfig; model?: string; modelId?: string } & import('./reasoning.js').ReasoningData;
export interface StudioRequest {
  text: string; original: string; model: SynthesisModel; voice: string;
  normalization?: NormalizedText; source: 'original' | 'prepared' | 'dialogue';
}
export interface SynthesisRecord extends StudioRequest {
  profileName?: string;
  mime?: 'audio/wav' | 'audio/mpeg';
  id: string; createdAt: string; sha256: string; durationSeconds: number; sampleRate: number;
  timing: SynthesisResult['timing']; environment: Record<string, unknown>;
}
export function validateNormalization(config: NormalizationConfig) {
  if (!config || !['none', 'rules', 'llm'].includes(config.method) || !['preserve', 'cyrillic'].includes(config.latin)
    || (config.method === 'llm' && (typeof config.profileId !== 'string' || !config.profileId || config.profileId.length > 160))) throw new Error('Некорректный режим нормализации.');
}
export function validateStudioText(text: string) {
  if (typeof text !== 'string' || !text.trim() || text.length > 16000 || /\p{Cc}/u.test(text.replace(/[\r\n\t]/g, ''))) throw new Error('Введите непустой текст до 16 000 символов.');
}
export function validateSynthesisRequest(request: SynthesisRequest, voices: readonly string[] = qwenTtsVoices) {
  if (!request || typeof request.requestId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(request.requestId)) throw new Error('Некорректный ID синтеза.');
  if (typeof request.text !== 'string' || !request.text.trim() || request.text.length > 2000 || /\p{Cc}/u.test(request.text.replace(/[\r\n\t]/g, ''))) throw new Error('Ожидается непустой текст до 2000 символов.');
  if (!voices.includes(request.voice) || request.language !== 'Russian') throw new Error('Неподдерживаемый голос или язык.');
  if (![4, 8].includes(request.threads) || !Number.isInteger(request.seed) || request.seed < 0 || request.seed > 2147483647) throw new Error('Некорректные параметры синтеза.');
}

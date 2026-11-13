export const gemmaProfileId = 'gemma4-e4b';
export const deepseekProfileId = 'deepseek/deepseek-v4.1-flash-1017';
export type ProfileRole = 'chat' | 'asr' | 'tts';
export type AudioProfileId = `http:${string}`;
export const reasoningEfforts = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export const thinkingFormats = ['effort', 'nested', 'deepseek', 'template', 'qwen-template'] as const;
export type ThinkingFormat = typeof thinkingFormats[number];
export const reasoningReplayFields = ['reasoning_content', 'reasoning', 'reasoning_details'] as const;
export type ReasoningReplayField = typeof reasoningReplayFields[number];
export const usesThinkingTemplate = (format?: ThinkingFormat) => format === 'template' || format === 'qwen-template';
export function thinkingEfforts(format: ThinkingFormat = 'effort'): readonly ReasoningEffort[] {
  if (format === 'template') return [];
  if (format === 'qwen-template') return ['low', 'medium', 'xhigh'];
  if (format === 'deepseek') return ['none', 'low', 'high', 'max'];
  return reasoningEfforts;
}

export const generationFields = {
  reply: { maxTokens: 'maxTokens', effort: 'reasoningEffort', thinking: 'thinkingEnabled', temperature: 'temperature' },
  normalization: { maxTokens: 'normalizationMaxTokens', effort: 'normalizationReasoningEffort', thinking: 'normalizationThinkingEnabled', temperature: 'normalizationTemperature' },
} as const;
export type GenerationTarget = keyof typeof generationFields;
type GenerationField = typeof generationFields[GenerationTarget][keyof typeof generationFields.reply];

export interface ModelProfile {
  id: string;
  role?: ProfileRole;
  name: string;
  model: string;
  contextSize: number;
  audio: boolean;
  thinkingFormat?: ThinkingFormat;
  reasoningReplay?: ReasoningReplayField;
  preserveThinking?: boolean;
  endpoint?: string;
  maxTokens?: number;
  normalizationMaxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  normalizationReasoningEffort?: ReasoningEffort;
  thinkingEnabled?: boolean;
  normalizationThinkingEnabled?: boolean;
  temperature?: number;
  normalizationTemperature?: number;
  voice?: string;
  format?: 'wav' | 'mp3' | 'pcm';
  pcmSampleRate?: number;
}

export interface ModelProfileInput extends Omit<ModelProfile, 'id'> {
  id?: string;
  key?: string;
}

export const gemmaProfile: ModelProfile = { id: gemmaProfileId, name: 'Gemma 4 E4B · HTTP', model: gemmaProfileId, endpoint: 'http://127.0.0.1:8080/v1/chat/completions', contextSize: 65536, audio: true, thinkingFormat: 'template', maxTokens: 512 };
export const deepseekProfile: ModelProfile = { id: deepseekProfileId, name: 'DeepSeek V4.1 Flash · RouterAI', model: deepseekProfileId, contextSize: 1048576, audio: false, thinkingFormat: 'nested', maxTokens: 16384, normalizationMaxTokens: 16384 };
export const profileRole = (profile: ModelProfile): ProfileRole => profile.role ?? 'chat';
export const isChatProfile = (profile: ModelProfile) => profileRole(profile) === 'chat' && (!!profile.endpoint || profile.id === deepseekProfileId);
export const sameChatConnection = (a: ModelProfile, b: ModelProfile) => a.id === b.id && a.endpoint === b.endpoint && a.model === b.model;

export type GenerationProfile = Pick<ModelProfile, 'contextSize' | GenerationField>;

export function generationSettings(profile: GenerationProfile, independent = false) {
  const fields = generationFields[independent ? 'normalization' : 'reply'];
  return {
    maxTokens: profile[fields.maxTokens] ?? (independent ? 6144 : Math.min(2048, Math.floor(profile.contextSize / 2))),
    effort: profile[fields.effort],
    thinkingEnabled: profile[fields.thinking],
    temperature: profile[fields.temperature],
  };
}

function speechProfile(id: string, role: 'asr' | 'tts', name: string, port: number, voice?: string): ModelProfile {
  return { id, role, name, model: id, contextSize: 8192, audio: false, voice,
    endpoint: `http://127.0.0.1:${port}/v1/audio/${role === 'asr' ? 'transcriptions' : 'speech'}`, ...(role === 'tts' ? { format: 'wav' } : {}) };
}
export const speechProfiles = [
  speechProfile('gigaam-v3-ctc', 'asr', 'GigaAM v3 CTC · audio.cpp', 8081),
  speechProfile('http:gigaam-onnx', 'asr', 'GigaAM v3 CTC · ONNX INT8, контроль', 8082),
  speechProfile('whisper-small', 'asr', 'faster-whisper Small INT8', 8082),
  speechProfile('qwen3-asr-0.6b', 'asr', 'Qwen3-ASR 0.6B · audio.cpp', 8081),
  { ...speechProfile('gemma4-e4b-no-thinking', 'asr', 'Gemma 4 E4B · прямое аудио, бенчмарк', 8080),
    endpoint: gemmaProfile.endpoint, model: gemmaProfile.model, audio: true },
  speechProfile('http:parakeet', 'asr', 'Parakeet TDT 0.6B v3', 8081),
  speechProfile('silero', 'tts', 'Silero v5.6 · CPU', 8082, 'eugene'),
  speechProfile('omni', 'tts', 'OmniVoice · audio.cpp', 8081, 'reference'),
  speechProfile('cosy', 'tts', 'CosyVoice 3 · audio.cpp', 8081, 'reference'),
  { ...speechProfile('http:router-asr', 'asr', 'Grok STT 1.0 · RouterAI', 8081),
    endpoint: 'https://routerai.ru/api/v1/audio/transcriptions', model: 'x-ai/grok-stt-1.0' },
  { ...speechProfile('http:router-tts', 'tts', 'Qwen Audio 3 TTS Flash · RouterAI', 8081, 'loongjohn'),
    endpoint: 'https://routerai.ru/api/v1/audio/speech', model: 'qwen/qwen-audio-3.0-tts-flash', format: 'mp3' as const },
];
export const defaultProfiles = [gemmaProfile, deepseekProfile, ...speechProfiles];
export const isAudioProfileId = (id: unknown): id is AudioProfileId => typeof id === 'string' && /^http:[a-zA-Z0-9-]{1,100}$/.test(id);

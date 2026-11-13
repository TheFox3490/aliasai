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
  reply: { maxTokens: 'maxTokens', effort: 'reasoningEffort', thinking: 'thinkingEnabled', temperature: 'temperature', sampling: 'sampling' },
  normalization: { maxTokens: 'normalizationMaxTokens', effort: 'normalizationReasoningEffort', thinking: 'normalizationThinkingEnabled', temperature: 'normalizationTemperature', sampling: 'normalizationSampling' },
} as const;
export type GenerationTarget = keyof typeof generationFields;
type GenerationField = typeof generationFields[GenerationTarget][keyof typeof generationFields.reply];

export type NumberBounds = { min: number; max: number; integer?: boolean };
export const temperatureBounds: NumberBounds = { min: 0, max: 2 };
export const tokenLimitBounds: NumberBounds = { min: 1, max: 131072, integer: true };
export const samplingParameters = {
  top_p: { min: 0, max: 1 },
  top_k: { min: 0, max: 4096, integer: true },
  min_p: { min: 0, max: 1, hint: 'llama.cpp / RouterAI' },
  top_a: { min: 0, max: 1, hint: 'RouterAI' },
  typical_p: { min: 0, max: 1, hint: 'llama.cpp' },
  frequency_penalty: { min: -2, max: 2 },
  presence_penalty: { min: -2, max: 2 },
  repeat_penalty: { min: 0.01, max: 2, hint: 'llama.cpp' },
  repeat_last_n: { min: 0, max: 32768, integer: true, hint: 'llama.cpp' },
  repetition_penalty: { min: 0, max: 2, hint: 'RouterAI' },
  seed: { min: 0, max: 4294967295, integer: true },
} satisfies Record<string, NumberBounds & { hint?: string }>;
export type SamplingParameter = keyof typeof samplingParameters;
export type SamplingSettings = Partial<Record<SamplingParameter, number>>;
export const samplingKeys = Object.keys(samplingParameters) as SamplingParameter[];

export function inNumberBounds(value: unknown, { min, max, integer }: NumberBounds): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isSafeInteger(value));
}

export function validSampling(values?: SamplingSettings): SamplingSettings {
  const sampling: SamplingSettings = {};
  for (const key of samplingKeys) {
    const value = values?.[key];
    if (inNumberBounds(value, samplingParameters[key])) sampling[key] = value;
  }
  return sampling;
}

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
  // null leaves the limit to the API; an absent setting uses the AliasAI default.
  maxTokens?: number | null;
  normalizationMaxTokens?: number | null;
  reasoningEffort?: ReasoningEffort;
  normalizationReasoningEffort?: ReasoningEffort;
  thinkingEnabled?: boolean;
  normalizationThinkingEnabled?: boolean;
  temperature?: number;
  normalizationTemperature?: number;
  sampling?: SamplingSettings;
  normalizationSampling?: SamplingSettings;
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

export function defaultGenerationLimit(contextSize: number, independent: boolean) {
  return independent ? 6144 : Math.min(2048, Math.floor(contextSize / 2));
}

export function generationSettings(profile: GenerationProfile, independent = false) {
  const fields = generationFields[independent ? 'normalization' : 'reply'];
  const maxTokens = profile[fields.maxTokens];
  const temperature = profile[fields.temperature];
  return {
    maxTokens: maxTokens === null ? undefined : maxTokens ?? defaultGenerationLimit(profile.contextSize, independent),
    effort: profile[fields.effort],
    thinkingEnabled: profile[fields.thinking],
    temperature: inNumberBounds(temperature, temperatureBounds) ? temperature : undefined,
    sampling: validSampling(profile[fields.sampling]),
  };
}

function speechProfile(id: string, role: 'asr' | 'tts', name: string, port: number, voice?: string): ModelProfile {
  return { id, role, name, model: id, contextSize: 8192, audio: false, voice,
    endpoint: `http://127.0.0.1:${port}/v1/audio/${role === 'asr' ? 'transcriptions' : 'speech'}`, ...(role === 'tts' ? { format: 'wav' } : {}) };
}
export const routerAiOrigin = 'https://routerai.ru';
const routerAiSpeechBase = `${routerAiOrigin}/api/v1/audio`;
export const grokStt1Id = 'http:router-asr';
export const grokStt2Id = 'http:router-grok-stt-2';
export const grokTtsId = 'http:router-grok-tts';
export const routerQwenTtsId = 'http:router-tts';
export const grokTtsVoice = 'eve';
export const routerAiSpeechIds = [grokStt2Id, grokTtsId, grokStt1Id, routerQwenTtsId] as const;
export const isRouterAiEndpoint = (endpoint?: string) => !!endpoint && URL.parse(endpoint)?.origin === routerAiOrigin;
export const isRouterAiChatProfile = (profile: ModelProfile) => isRouterAiEndpoint(profile.endpoint) || (!profile.endpoint && profile.id === deepseekProfileId);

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
  { id: grokStt2Id, role: 'asr', name: 'Grok STT 2.0 · RouterAI', model: 'x-ai/grok-stt-2.0',
    endpoint: `${routerAiSpeechBase}/transcriptions`, contextSize: 8192, audio: false },
  { id: grokTtsId, role: 'tts', name: 'Grok Voice TTS 1.0 · RouterAI', model: 'x-ai/grok-voice-tts-1.0',
    endpoint: `${routerAiSpeechBase}/speech`, contextSize: 8192, audio: false, voice: grokTtsVoice, format: 'mp3' },
  { id: grokStt1Id, role: 'asr', name: 'Grok STT 1.0 · RouterAI', model: 'x-ai/grok-stt-1.0',
    endpoint: `${routerAiSpeechBase}/transcriptions`, contextSize: 8192, audio: false },
  { id: routerQwenTtsId, role: 'tts', name: 'Qwen Audio 3 TTS Flash · RouterAI', model: 'qwen/qwen-audio-3.0-tts-flash',
    endpoint: `${routerAiSpeechBase}/speech`, contextSize: 8192, audio: false, voice: 'loongjohn', format: 'mp3' },
] satisfies ModelProfile[];
export const defaultProfiles = [gemmaProfile, deepseekProfile, ...speechProfiles];
export const isAudioProfileId = (id: unknown): id is AudioProfileId => typeof id === 'string' && /^http:[a-zA-Z0-9-]{1,100}$/.test(id);

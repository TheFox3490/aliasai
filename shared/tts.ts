// Prepared integration contract; no IPC/UI or dialogue integration yet.
export const qwenTtsModel = 'qwen3-tts-0.6b-customvoice';
export const qwenTtsVoices = ['aiden', 'ryan', 'serena', 'vivian', 'uncle_fu', 'dylan', 'eric', 'ono_anna', 'sohee'] as const;
export type TtsVoice = typeof qwenTtsVoices[number];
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
export function validateSynthesisRequest(request: SynthesisRequest) {
  if (!request || typeof request.requestId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(request.requestId)) throw new Error('Некорректный ID синтеза.');
  if (typeof request.text !== 'string' || !request.text.trim() || request.text.length > 2000 || /\p{Cc}/u.test(request.text.replace(/[\r\n\t]/g, ''))) throw new Error('Ожидается непустой текст до 2000 символов.');
  if (!qwenTtsVoices.includes(request.voice) || request.language !== 'Russian') throw new Error('Неподдерживаемый голос или язык.');
  if (![4, 8].includes(request.threads) || !Number.isInteger(request.seed) || request.seed < 0 || request.seed > 2147483647) throw new Error('Некорректные параметры синтеза.');
}

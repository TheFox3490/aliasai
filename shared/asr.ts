import type { AudioProfileId } from './model-profiles.js';
export type AsrRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted';
export type GemmaModel = 'gemma4-e4b-no-thinking' | 'gemma4-e4b-thinking';
export type AsrModel = 'whisper-small' | 'gigaam-v3-ctc' | 'qwen3-asr-0.6b' | GemmaModel | AudioProfileId;
export const asrModels: Record<AsrModel, string> = { 'whisper-small': 'Whisper small', 'gigaam-v3-ctc': 'GigaAM v3 CTC', 'qwen3-asr-0.6b': 'Qwen3-ASR 0.6B', 'gemma4-e4b-no-thinking': 'Gemma 4 E4B · без мышления', 'gemma4-e4b-thinking': 'Gemma 4 E4B · мышление вкл.' };
export const asrPrecision: Record<AsrModel, string> = { 'whisper-small': 'INT8', 'gigaam-v3-ctc': 'INT8', 'qwen3-asr-0.6b': 'FP32', 'gemma4-e4b-no-thinking': 'UD-Q4_K_XL', 'gemma4-e4b-thinking': 'UD-Q4_K_XL' };
export const asrDecoder: Record<AsrModel, string> = { 'whisper-small': 'beam 1', 'gigaam-v3-ctc': 'CTC greedy', 'qwen3-asr-0.6b': 'greedy', 'gemma4-e4b-no-thinking': 'T1 p0.95 k64', 'gemma4-e4b-thinking': 'T1 p0.95 k64' };
export const isAsrModel = (value: unknown): value is Exclude<AsrModel, AudioProfileId> => typeof value === 'string' && Object.hasOwn(asrModels, value);
export const isGemmaModel = (model: AsrModel): model is GemmaModel => model === 'gemma4-e4b-no-thinking' || model === 'gemma4-e4b-thinking';
export const configModel = (config: AsrConfig): AsrModel => config.pipeline === 'http-asr-v1' || config.pipeline === 'gemma4-e4b-llama-cpu-v1' ? config.model : config.pipeline === 'qwen3-asr-0.6b-transformers-cpu-fp32-v1' ? 'qwen3-asr-0.6b' : config.pipeline === 'gigaam-v3-ctc-onnx-int8-v1' ? 'gigaam-v3-ctc' : 'whisper-small';
export const asrLabel = (config: AsrConfig) => config.pipeline === 'http-asr-v1' ? config.name : asrModels[configModel(config)];
interface CpuConfig {
  repository: string;
  revision: string;
  computeType: 'int8' | 'float32' | 'mixed-gguf';
  device: 'cpu';
  cpuThreads: 4 | 8;
  language: 'ru';
  timeoutMs: number;
}
export interface WhisperConfig extends CpuConfig {
  computeType: 'int8';
  pipeline: 'faster-whisper-small-cpu-v1';
  model: 'small';
  beamSize: 1;
  temperature: 0;
  conditionOnPreviousText: false;
  vadFilter: false;
}
export interface GigaamConfig extends CpuConfig {
  computeType: 'int8';
  pipeline: 'gigaam-v3-ctc-onnx-int8-v1';
  model: 'gigaam-v3-ctc';
  decoder: 'ctc-greedy';
  runtime: 'onnx-asr-0.12.0';
  preprocessing: 'pyav-16000-mono+gigaam-v3-numpy-v1';
  vadFilter: false;
}
export interface QwenConfig extends CpuConfig {
  pipeline: 'qwen3-asr-0.6b-transformers-cpu-fp32-v1';
  model: 'qwen3-asr-0.6b';
  computeType: 'float32';
  decoder: 'greedy';
  runtime: 'qwen-asr-0.0.6+transformers-4.57.6';
  runtimeLockSha256: string;
  preprocessing: 'pyav-16000-mono+qwen-processor-v1';
  context: '';
  maxNewTokens: 256;
  doSample: false;
  numBeams: 1;
  attention: 'sdpa';
  forcedAligner: false;
}
export interface GemmaConfig extends CpuConfig {
  pipeline: 'gemma4-e4b-llama-cpu-v1';
  model: GemmaModel;
  computeType: 'mixed-gguf';
  quantization: 'UD-Q4_K_XL';
  projector: 'mmproj-BF16.gguf';
  runtime: 'llama.cpp-b12032-win-cpu-x64';
  runtimeLockSha256: string;
  modelLockSha256: string;
  contextSize: number;
  temperature: 1;
  topP: 0.95;
  topK: 64;
  minP: 0.05;
  seed: 42;
  maxTokens: 4096;
  enableThinking: boolean;
  prompt: string;
  promptVersion: 'ru-verbatim-v1';
  cachePrompt: false;
  parallel: 1;
  reasoningFormat: 'deepseek';
}
export interface HttpAsrConfig {
  pipeline: 'http-asr-v1';
  model: AsrModel;
  name: string;
  endpoint: string;
  modelId: string;
  cpuThreads: 4 | 8;
  language: 'ru';
}
export type AsrConfig = WhisperConfig | GigaamConfig | QwenConfig | GemmaConfig | HttpAsrConfig;
export interface AsrSegment { start: number; end: number; text: string; avgLogprob: number; noSpeechProbability: number }
export interface AsrRun {
  id: string;
  recordingId: string;
  sourceSha256: string;
  referenceRevision: number;
  startedAt: string;
  finishedAt: string | null;
  status: AsrRunStatus;
  config: AsrConfig;
  environment: Record<string, unknown> | null;
  text: string;
  error: string;
  modelLoadMs: number | null;
  inferenceMs: number | null;
  totalMs: number | null;
  coldModel: boolean | null;
  segments: AsrSegment[];
}
export interface AsrResult {
  text: string;
  modelLoadMs: number;
  inferenceMs: number;
  coldModel: boolean;
  environment: Record<string, unknown>;
  segments: AsrSegment[];
}
export interface AsrStatus {
  busy: boolean;
  phase: 'idle' | 'starting' | 'loading' | 'recognizing';
  recordingId: string | null;
  runId: string | null;
}
export interface AsrRunPage { items: AsrRun[]; total: number }

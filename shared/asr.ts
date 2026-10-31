export type AsrRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted';
export type AsrModel = 'whisper-small' | 'gigaam-v3-ctc' | 'qwen3-asr-0.6b';
export const asrModels: Record<AsrModel, string> = { 'whisper-small': 'Whisper small', 'gigaam-v3-ctc': 'GigaAM v3 CTC', 'qwen3-asr-0.6b': 'Qwen3-ASR 0.6B' };
export const asrPrecision: Record<AsrModel, string> = { 'whisper-small': 'INT8', 'gigaam-v3-ctc': 'INT8', 'qwen3-asr-0.6b': 'FP32' };
export const asrDecoder: Record<AsrModel, string> = { 'whisper-small': 'beam 1', 'gigaam-v3-ctc': 'CTC greedy', 'qwen3-asr-0.6b': 'greedy' };
export const isAsrModel = (value: unknown): value is AsrModel => typeof value === 'string' && Object.hasOwn(asrModels, value);
export const configModel = (config: AsrConfig): AsrModel => config.pipeline === 'qwen3-asr-0.6b-transformers-cpu-fp32-v1' ? 'qwen3-asr-0.6b' : config.pipeline === 'gigaam-v3-ctc-onnx-int8-v1' ? 'gigaam-v3-ctc' : 'whisper-small';
interface CpuConfig {
  repository: string;
  revision: string;
  computeType: 'int8' | 'float32';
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
export type AsrConfig = WhisperConfig | GigaamConfig | QwenConfig;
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

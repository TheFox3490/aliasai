export type AsrRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted';
export type AsrModel = 'whisper-small' | 'gigaam-v3-ctc';
export const asrModels: Record<AsrModel, string> = { 'whisper-small': 'Whisper small', 'gigaam-v3-ctc': 'GigaAM v3 CTC' };
export const isAsrModel = (value: unknown): value is AsrModel => typeof value === 'string' && Object.hasOwn(asrModels, value);
export const configModel = (config: AsrConfig): AsrModel => config.pipeline === 'gigaam-v3-ctc-onnx-int8-v1' ? 'gigaam-v3-ctc' : 'whisper-small';
interface CpuConfig {
  repository: string;
  revision: string;
  computeType: 'int8';
  device: 'cpu';
  cpuThreads: 4 | 8;
  language: 'ru';
  timeoutMs: number;
}
export interface WhisperConfig extends CpuConfig {
  pipeline: 'faster-whisper-small-cpu-v1';
  model: 'small';
  beamSize: 1;
  temperature: 0;
  conditionOnPreviousText: false;
  vadFilter: false;
}
export interface GigaamConfig extends CpuConfig {
  pipeline: 'gigaam-v3-ctc-onnx-int8-v1';
  model: 'gigaam-v3-ctc';
  decoder: 'ctc-greedy';
  runtime: 'onnx-asr-0.12.0';
  preprocessing: 'pyav-16000-mono+gigaam-v3-numpy-v1';
  vadFilter: false;
}
export type AsrConfig = WhisperConfig | GigaamConfig;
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

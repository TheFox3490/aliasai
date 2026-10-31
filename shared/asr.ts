export type AsrRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted';
export interface AsrConfig {
  pipeline: 'faster-whisper-small-cpu-v1';
  model: 'small';
  repository: string;
  revision: string;
  computeType: 'int8';
  device: 'cpu';
  cpuThreads: 4 | 8;
  language: 'ru';
  beamSize: 1;
  temperature: 0;
  conditionOnPreviousText: false;
  vadFilter: false;
  timeoutMs: number;
}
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

import type { SaveRecordingRequest, SavedRecording } from './recording.js';
import type { AnnotationUpdate, CatalogPage, CatalogQuery, RecordingDetail, RecordingSession, SessionInput, SessionUpdate, SessionUpdateResult } from './catalog.js';
import type { EvaluationReport, EvaluationRequest } from './evaluation.js';
import type { AsrModel, AsrRun, AsrRunPage, AsrStatus } from './asr.js';
import type { Dialogue, DialogueConfig, DialogueSend, DialogueStatus, DialogueSummary } from './dialogue.js';

export interface RuntimeInfo {
  platform: string;
  electron: string;
  chromium: string;
  node: string;
}

export interface AliasApi {
  listDialogues: () => Promise<DialogueSummary[]>;
  createDialogue: (config: DialogueConfig) => Promise<Dialogue>;
  getDialogue: (id: string) => Promise<Dialogue>;
  sendDialogue: (request: DialogueSend) => Promise<void>;
  getDialogueStatus: () => Promise<DialogueStatus>;
  cancelDialogue: () => Promise<void>;
  readDialogueAudio: (dialogueId: string, turnId: string) => Promise<Uint8Array>;
  getRuntimeInfo: () => Promise<RuntimeInfo>;
  saveRecording: (request: SaveRecordingRequest) => Promise<SavedRecording>;
  openRecordingsFolder: () => Promise<void>;
  listRecordings: (query?: CatalogQuery) => Promise<CatalogPage>;
  getRecording: (id: string) => Promise<RecordingDetail>;
  readRecordingAudio: (id: string) => Promise<Uint8Array>;
  updateAnnotation: (update: AnnotationUpdate) => Promise<RecordingDetail>;
  takeUnloadAction: () => Promise<'close' | 'reload'>;
  transcribeRecording: (id: string, threads: 4 | 8, model?: AsrModel) => Promise<AsrRun>;
  listAsrRuns: (id: string, offset?: number) => Promise<AsrRunPage>;
  getAsrStatus: () => Promise<AsrStatus>;
  cancelAsr: () => Promise<void>;
  listSessions: () => Promise<RecordingSession[]>;
  createSession: (input: SessionInput) => Promise<RecordingSession>;
  updateSession: (input: SessionUpdate) => Promise<SessionUpdateResult>;
  trashRecording: (id: string, trashed: boolean) => Promise<RecordingDetail>;
  startEvaluation: (input: EvaluationRequest) => Promise<EvaluationReport>;
  getEvaluation: (id: string) => Promise<EvaluationReport>;
  listEvaluations: (offset?: number) => Promise<(Omit<EvaluationReport, 'items'> & { count: number })[]>;
  getEvaluationStatus: () => Promise<string | null>;
  cancelEvaluation: () => Promise<void>;
}


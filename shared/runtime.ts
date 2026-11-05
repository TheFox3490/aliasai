import type { SaveRecordingRequest, SavedRecording } from './recording.js';
import type { AnnotationUpdate, CatalogPage, CatalogQuery, RecordingDetail, RecordingSession, SessionInput, SessionUpdate, SessionUpdateResult } from './catalog.js';
import type { EvaluationReport, EvaluationRequest } from './evaluation.js';
import type { AsrModel, AsrRun, AsrRunPage, AsrStatus } from './asr.js';
import type { Dialogue, DialogueConfig, DialogueSend, DialogueSpeech, DialogueStatus, DialogueSummary } from './dialogue.js';
import type { NormalizationConfig, NormalizedText, StudioRequest, SynthesisRecord } from './tts.js';
import type { ModelProfile, ModelProfileInput } from './model-profiles.js';

export interface RuntimeInfo {
  platform: string;
  electron: string;
  chromium: string;
  node: string;
}

export interface AliasApi {
  listDialogues: () => Promise<DialogueSummary[]>;
  createDialogue: (config: DialogueConfig) => Promise<Dialogue>;
  updateDialogueConnection: (id: string, config: DialogueConfig) => Promise<Dialogue>;
  getDialogue: (id: string) => Promise<Dialogue>;
  sendDialogue: (request: DialogueSend) => Promise<void>;
  retryDialogue: (id: string, turnId: string) => Promise<void>;
  getDialogueStatus: () => Promise<DialogueStatus>;
  cancelDialogue: () => Promise<void>;
  readDialogueAudio: (dialogueId: string, turnId: string) => Promise<Uint8Array>;
  updateDialogueSpeech: (id: string, speech: DialogueSpeech) => Promise<Dialogue>;
  normalizeText: (text: string, config: NormalizationConfig) => Promise<NormalizedText>;
  synthesizeText: (input: StudioRequest) => Promise<SynthesisRecord>;
  listSyntheses: (offset?: number) => Promise<SynthesisRecord[]>;
  readSynthesisAudio: (id: string) => Promise<Uint8Array>;
  cancelSynthesis: () => Promise<void>;
  listModelProfiles: () => Promise<ModelProfile[]>;
  saveModelProfile: (input: ModelProfileInput) => Promise<ModelProfile>;
  testModelProfile: (id: string) => Promise<string>;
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


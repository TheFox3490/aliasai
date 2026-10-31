import type { RecordingMetadata } from './recording.js';

export type ReferenceStatus = 'draft' | 'verified' | 'excluded';
export interface Annotation {
  word: string;
  conditions: string;
  referenceText: string;
  referenceStatus: ReferenceStatus;
}
export interface RecordingSummary extends Annotation {
  id: string;
  startedAt: string;
  microphoneLabel: string;
  sampleRate: number;
  samples: number;
  durationSeconds: number;
  revision: number;
  updatedAt: string;
  sessionId: string | null;
  sessionName: string;
  speaker: string;
  deletedAt: string | null;
}
export interface RecordingDetail extends RecordingSummary {
  metadata: RecordingMetadata;
  wavPath: string;
  sha256: string;
}
export interface CatalogQuery {
  query?: string;
  status?: ReferenceStatus | 'all';
  offset?: number;
  limit?: number;
  trash?: boolean;
  sessionId?: string | null;
}
export interface CatalogPage {
  items: RecordingSummary[];
  total: number;
  totalAll: number;
  trashTotal: number;
  warnings: string[];
}

export interface RecordingSession { id: string; name: string; conditions: string; speaker: string; createdAt: string }
export type SessionInput = Pick<RecordingSession, 'name' | 'conditions' | 'speaker'>;
export interface SessionUpdate extends SessionInput {
  id: string;
  expected: SessionInput;
  updateMatchingConditions: boolean;
}
export interface SessionUpdateResult { session: RecordingSession; updatedRecordings: number }
export interface AnnotationUpdate extends Annotation {
  id: string;
  expectedRevision: number;
}

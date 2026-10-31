export type StopReason = 'released' | 'max-duration' | 'blur' | 'device-ended' | 'disconnect';

export interface CaptureOptions {
  deviceId: string;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
}

export interface RecordingMetadata {
  schemaVersion: 1;
  startedAt: string;
  stopReason: StopReason;
  limitSeconds: 15 | 20;
  microphoneLabel: string;
  requested: CaptureOptions;
  trackSettings: MediaTrackSettings;
  audioContextSampleRate: number;
}

export interface SaveRecordingRequest {
  context?: { word: string; sessionId: string | null };
  wav: Uint8Array;
  metadata: RecordingMetadata;
}

export interface SavedRecording {
  id: string;
  wavPath: string;
  metadataPath: string;
  sampleRate: number;
  samples: number;
  durationSeconds: number;
}

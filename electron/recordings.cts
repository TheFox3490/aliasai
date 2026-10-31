import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { inspectWav } from '../shared/wav.js';
import type { SaveRecordingRequest, SavedRecording } from '../shared/recording.js';

export function validateRecording(request: SaveRecordingRequest) {
  if (!request || !(request.wav instanceof Uint8Array)) throw new Error('Invalid recording');
  const info = inspectWav(request.wav);
  const meta = request.metadata;
  const reasons = ['released', 'max-duration', 'blur', 'device-ended', 'disconnect'];
  if (!meta || JSON.stringify(meta).length > 16000 || meta.schemaVersion !== 1
      || !Number.isFinite(Date.parse(meta.startedAt)) || !reasons.includes(meta.stopReason)
      || ![15, 20].includes(meta.limitSeconds) || info.durationSeconds > meta.limitSeconds
      || meta.audioContextSampleRate !== info.sampleRate || typeof meta.microphoneLabel !== 'string'
      || !meta.requested || typeof meta.requested.deviceId !== 'string'
      || !['noiseSuppression', 'echoCancellation', 'autoGainControl'].every(key => typeof meta.requested[key as keyof typeof meta.requested] === 'boolean')
      || !meta.trackSettings || typeof meta.trackSettings !== 'object') {
    throw new Error('Invalid capture metadata');
  }
  return info;
}

export async function saveRecording(directory: string, request: SaveRecordingRequest): Promise<SavedRecording> {
  const info = validateRecording(request);
  const meta = request.metadata;
  await mkdir(directory, { recursive: true });
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}_${randomUUID()}`;
  const wavPath = path.join(directory, `${id}.wav`);
  const metadataPath = path.join(directory, `${id}.json`);
  await writeFile(wavPath, request.wav, { flag: 'wx' });
  try {
    await writeFile(metadataPath, JSON.stringify({
      ...meta, id, ...info, format: { encoding: 'PCM_S16LE', channels: 1, bitsPerSample: 16 },
    }, null, 2), { flag: 'wx' });
  } catch (error) {
    await unlink(wavPath).catch(() => undefined);
    throw error;
  }
  return { id, wavPath, metadataPath, ...info };
}

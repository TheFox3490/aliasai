/** The capture format is mono, little-endian PCM16 at the AudioContext rate. */
export function encodeWav(chunks: Float32Array[], sampleRate: number): ArrayBuffer {
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error('Unsupported sample rate');
  }
  const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (!samples || samples > sampleRate * 20) throw new Error('Invalid recording length');
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, buffer.byteLength - 8, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (const sample of chunk) {
      const value = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0));
      view.setInt16(offset, Math.round(value * (value < 0 ? 32768 : 32767)), true);
      offset += 2;
    }
  }
  return buffer;
}

/** Validate our fixed WAV format. Capture defaults to 20 s; TTS supplies its own bound. */
export function inspectWav(bytes: Uint8Array, maxDurationSeconds = 20) {
  if (!Number.isFinite(maxDurationSeconds) || maxDurationSeconds <= 0 || maxDurationSeconds > 300) throw new Error('Invalid WAV duration limit');
  if (bytes.byteLength < 46 || bytes.byteLength > 44 + 192000 * maxDurationSeconds * 2) throw new Error('Invalid WAV size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const sampleRate = view.getUint32(24, true);
  const dataSize = view.getUint32(40, true);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data'
      || view.getUint32(4, true) !== bytes.byteLength - 8 || view.getUint32(16, true) !== 16
      || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1
      || view.getUint16(34, true) !== 16 || view.getUint16(32, true) !== 2
      || sampleRate < 8000 || sampleRate > 192000 || view.getUint32(28, true) !== sampleRate * 2
      || dataSize !== bytes.byteLength - 44 || dataSize % 2 !== 0 || dataSize > sampleRate * maxDurationSeconds * 2) {
    throw new Error('Invalid PCM16 mono WAV');
  }
  return { sampleRate, samples: dataSize / 2, durationSeconds: dataSize / 2 / sampleRate };
}

/** Guard against accidental taps and near-digital silence, not a speech/VAD classifier.
 * Do not gate Omni on ASR text: a failed ASR can still have useful speech for Omni.
 */
export function captureAudioIssue(bytes: Uint8Array): string | null {
  if (!(bytes instanceof Uint8Array)) throw new Error('Некорректное аудио.');
  const info = inspectWav(bytes);
  if (info.durationSeconds < 0.5) return 'Слишком короткое нажатие. Минимальная длительность — 0,5 с. Запись не принята.';
  const view = new DataView(bytes.buffer, bytes.byteOffset + 44, bytes.byteLength - 44);
  const frame = Math.round(info.sampleRate * 0.02);
  let signalSamples = 0;
  for (let start = 0; start < info.samples; start += frame) {
    const end = Math.min(start + frame, info.samples);
    let sum = 0;
    for (let index = start; index < end; index++) { const value = view.getInt16(index * 2, true) / 32768; sum += value * value; }
    // A deliberately low -70 dBFS floor preserves quiet and short speech.
    if (Math.sqrt(sum / (end - start)) >= 0.00031623) signalSamples += end - start;
  }
  if (signalSamples < info.sampleRate * 0.04) return 'Не получен заметный звуковой сигнал. Проверьте микрофон и повторите. Запись не принята.';
  return null;
}

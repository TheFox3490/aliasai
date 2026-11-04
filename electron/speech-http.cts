import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AsrEngine } from './asr-manager.cjs';
import type { ModelProfiles } from './model-profiles.cjs';
import type { ModelProfile } from '../shared/model-profiles.js';

const transcriptionPrompt = 'Дословно расшифруй русскую речь на аудиозаписи. Сохрани повторы, оговорки и слова-паразиты. Не пересказывай, не исправляй речь и не добавляй пояснения. Выведи только расшифровку.';

async function post(profiles: ModelProfiles, profile: ModelProfile, body: FormData | string, signal: AbortSignal) {
  const { endpoint, key } = await profiles.credentials(profile);
  try {
    // Buffer the small WAV upload so aborting fetch cannot close a multipart stream mid-enqueue.
    const multipart = typeof body === 'string' ? null : new Response(body);
    const payload = typeof body === 'string' ? body : await multipart!.arrayBuffer();
    signal.throwIfAborted();
    const response = await fetch(endpoint, { method: 'POST', body: payload, signal, redirect: 'error', headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': multipart?.headers.get('content-type') ?? 'application/json',
    } });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 800);
      let message = '';
      try { message = String(JSON.parse(detail).error?.message ?? ''); } catch { /* No structured error. */ }
      if (key) message = message.replaceAll(key, '[REDACTED]');
      throw new Error(`HTTP ${response.status}${message ? ` · ${message}` : ''}`);
    }
    return response;
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(`${profile.name} · ${new URL(endpoint).host}: ${(error as Error).message}`);
  }
}

export function httpAsr(profiles: ModelProfiles, profile: ModelProfile): AsrEngine {
  const controller = new AbortController();
  return {
    async transcribe(input, phase) {
      const bytes = await readFile(input.audioPath);
      if (createHash('sha256').update(bytes).digest('hex') !== input.sha256) throw new Error('Исходная запись изменилась.');
      const form = new FormData();
      form.set('model', profile.model);
      form.set('language', 'ru');
      form.set('file', new Blob([bytes], { type: 'audio/wav' }), 'recording.wav');
      if (profile.id === 'whisper-small' || profile.id === 'http:gigaam-onnx') form.set('threads', String(input.threads));
      phase('recognizing');
      const started = performance.now();
      const body = profile.audio ? JSON.stringify({ model: profile.model, max_tokens: profile.maxTokens ?? 4096, stream: false, messages: [
        { role: 'user', content: [{ type: 'text', text: transcriptionPrompt }, { type: 'input_audio', input_audio: { data: bytes.toString('base64'), format: 'wav' } }] },
      ] }) : form;
      const response = await post(profiles, profile, body, AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]));
      const raw = await response.json();
      if (profile.audio && raw.choices?.[0]?.finish_reason !== 'stop') throw new Error(`${profile.name}: расшифровка не завершена.`);
      const result = profile.audio ? { ...raw, text: raw.choices[0].message?.content } : raw;
      if (typeof result?.text !== 'string') throw new Error(`${profile.name}: в ответе ASR отсутствует текст.`);
      const elapsed = performance.now() - started;
      const metric = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
      const segments = Array.isArray(result.segments) ? result.segments.filter((item: any) =>
        typeof item?.text === 'string' && [item.start, item.end, item.avgLogprob, item.noSpeechProbability].every(Number.isFinite)) : [];
      return { text: result.text, segments, modelLoadMs: metric(result.modelLoadMs, 0),
        inferenceMs: metric(result.inferenceMs, metric(result.timing?.wall_ms, elapsed)),
        coldModel: result.coldModel === true,
        environment: { ...(result.environment ?? {}), endpoint: profile.endpoint, modelId: profile.model, returnedModel: result.model ?? null,
          ...(profile.audio ? { prompt: transcriptionPrompt, promptVersion: 'ru-verbatim-v1' } : {}),
          usage: result.usage ?? null, serverTimings: result.timing ?? null,
          requestMs: elapsed, coldModelReported: typeof result.coldModel === 'boolean' } };
    },
    dispose: () => controller.abort(),
  };
}

function pcmWav(pcm: Buffer, rate: number) {
  if (!pcm.length || pcm.length % 2) throw new Error('Некорректный PCM16.');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(pcm.length + 36, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function speechWavInfo(bytes: Buffer) {
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF'
      || bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Некорректный WAV от сервера синтеза.');
  let sampleRate = 0, frameBytes = 0, dataBytes = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > bytes.length) throw new Error('Обрезанный WAV синтеза.');
    if (type === 'fmt ' && size >= 16) {
      const channels = bytes.readUInt16LE(start + 2);
      sampleRate = bytes.readUInt32LE(start + 4); frameBytes = channels * 2;
      if (bytes.readUInt16LE(start) !== 1 || ![1, 2].includes(channels) || bytes.readUInt16LE(start + 14) !== 16
          || sampleRate < 8000 || sampleRate > 192000) throw new Error('Ожидается PCM16 моно или стерео.');
    }
    if (type === 'data') dataBytes = size;
    offset = start + size + (size % 2);
  }
  const durationSeconds = dataBytes / (sampleRate * frameBytes);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 300 || dataBytes % frameBytes) throw new Error('Некорректная длительность WAV синтеза.');
  return { sampleRate, durationSeconds };
}

// Layer III frame durations are independent of bitrate, including VBR files.
function mp3Info(bytes: Buffer) {
  let offset = bytes.toString('ascii', 0, 3) === 'ID3' && bytes.length >= 10
    ? 10 + (bytes[6] << 21 | bytes[7] << 14 | bytes[8] << 7 | bytes[9]) + (bytes[5] & 16 ? 10 : 0) : 0;
  let durationSeconds = 0, sampleRate = 0;
  const rates = [44100, 48000, 32000];
  const v1Rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const v2Rates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  while (offset + 4 <= bytes.length) {
    const h = bytes.readUInt32BE(offset), version = (h >>> 19) & 3;
    const rate = rates[(h >>> 10) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const bitrate = (version === 3 ? v1Rates : v2Rates)[(h >>> 12) & 15];
    if ((h >>> 21) !== 2047 || ((h >>> 17) & 3) !== 1 || version === 1 || !rate || !bitrate) break;
    const samples = version === 3 ? 1152 : 576;
    const length = Math.floor(samples * bitrate * 125 / rate) + ((h >>> 9) & 1);
    if (offset + length > bytes.length || (sampleRate && rate !== sampleRate)) break;
    sampleRate = rate; durationSeconds += samples / rate; offset += length;
  }
  if (!durationSeconds) throw new Error('Некорректный MP3 от сервера синтеза.');
  return { sampleRate, durationSeconds };
}

export async function httpSpeech(profiles: ModelProfiles, profile: ModelProfile, text: string, voice: string, signal: AbortSignal) {
  const started = performance.now();
  const response = await post(profiles, profile, JSON.stringify({ model: profile.model, input: text, voice, response_format: profile.format ?? 'wav' }), signal);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Сервер синтеза не вернул звук.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 32_000_000) { await reader.cancel(); throw new Error('Сервер вернул слишком большой аудиофайл.'); }
    chunks.push(value);
  }
  let bytes = Buffer.concat(chunks);
  const type = response.headers.get('content-type')?.split(';')[0];
  const mime: 'audio/mpeg' | 'audio/wav' = type === 'audio/mpeg' || (type === 'application/octet-stream' && profile.format === 'mp3') ? 'audio/mpeg' : 'audio/wav';
  if (type === 'audio/pcm' || (type === 'application/octet-stream' && profile.format === 'pcm')) {
    if (!profile.pcmSampleRate) throw new Error('Для PCM укажите частоту дискретизации в профиле.');
    bytes = pcmWav(bytes, profile.pcmSampleRate);
  }
  const info = mime === 'audio/mpeg' ? mp3Info(bytes) : speechWavInfo(bytes);
  const elapsed = performance.now() - started;
  return { bytes, mime, ...info, sha256: createHash('sha256').update(bytes).digest('hex'),
    timing: { readyMs: 0, modelLoadMs: 0, synthesisMs: elapsed, saveMs: 0, totalMs: elapsed, realTimeFactor: elapsed / 1000 / info.durationSeconds },
    environment: { model: profile.model, endpoint: profile.endpoint, generationId: response.headers.get('x-generation-id') } };
}

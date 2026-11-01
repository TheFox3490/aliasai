import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { captureAudioIssue, encodeWav, inspectWav } from '../shared/wav.ts';

test('capture rejects sub-half-second taps, silence and clicks; accepts exactly half a second and quiet signal', () => {
  const wav = (data: Float32Array, rate = 16000) => new Uint8Array(encodeWav([data], rate));
  assert.match(captureAudioIssue(wav(new Float32Array(1451).fill(.1)))!, /короткое/);
  assert.match(captureAudioIssue(wav(new Float32Array(16000)))!, /сигнал/);
  const click = new Float32Array(16000); click[8000] = .5;
  assert.match(captureAudioIssue(wav(click))!, /сигнал/);
  for (const rate of [16000, 48000]) {
    assert.match(captureAudioIssue(wav(new Float32Array(rate / 2 - 1).fill(.1), rate))!, /0,5 с/);
    assert.equal(captureAudioIssue(wav(new Float32Array(rate / 2).fill(.1), rate)), null);
    const quiet = new Float32Array(rate * .5);
    for (let i = rate * .1; i < rate * .16; i++) quiet[i] = .002 * Math.sin(2 * Math.PI * 220 * i / rate);
    assert.equal(captureAudioIssue(wav(quiet, rate)), null);
  }
});

test('PCM WAV: correct timing, byte order, clipping and invalid header rejection', () => {
  const wav = new Uint8Array(encodeWav([new Float32Array([-2, -1, 0]), new Float32Array([0.5, 1, 2, NaN])], 48000));
  assert.deepEqual(inspectWav(wav), { sampleRate: 48000, samples: 7, durationSeconds: 7 / 48000 });
  const data = new DataView(wav.buffer, 44);
  assert.deepEqual(Array.from({ length: 7 }, (_, index) => data.getInt16(index * 2, true)), [-32768, -32768, 0, 16384, 32767, 32767, 0]);
  wav[22] = 2;
  assert.throws(() => inspectWav(wav));
  assert.throws(() => encodeWav([], 48000));
  assert.throws(() => encodeWav([new Float32Array(48000 * 20 + 1)], 48000));
});

function worklet() {
  const messages: any[] = [];
  let Processor: any;
  class Base { port = { onmessage: null as any, postMessage: (message: any) => messages.push(message) }; }
  const context = vm.createContext({ AudioWorkletProcessor: Base, sampleRate: 48000, registerProcessor: (_name: string, value: any) => { Processor = value; } });
  vm.runInContext(readFileSync(new URL('../src/audio/capture.worklet.js', import.meta.url), 'utf8'), context);
  const processor = new Processor();
  const command = (data: object) => processor.port.onmessage({ data });
  return { processor, messages, command };
}

test('PTT retains only the held interval, downmixes, and flushes the final partial block once', () => {
  const { processor, messages, command } = worklet();
  const block = [new Float32Array(128).fill(0.5), new Float32Array(128).fill(0.25)];
  processor.process([block]);
  command({ type: 'start', limitSeconds: 15 });
  for (let i = 0; i < 40; i++) processor.process([block]);
  command({ type: 'stop', reason: 'released' });
  command({ type: 'stop', reason: 'blur' });
  processor.process([block]);
  const samples = messages.filter(message => message.type === 'samples').flatMap(message => Array.from(message.samples));
  assert.equal(samples.length, 40 * 128);
  assert.ok(samples.every(value => value === 0.375));
  assert.equal(messages.filter(message => message.type === 'stopped').length, 1);
  assert.equal(messages.find(message => message.type === 'stopped').reason, 'released');
});

test('audio-thread limit is exact, even when the UI never sends a release', () => {
  const { processor, messages, command } = worklet();
  command({ type: 'start', limitSeconds: 15 });
  const block = [new Float32Array(128).fill(0.1)];
  for (let i = 0; i < 6000; i++) processor.process([block]);
  assert.equal(messages.filter(message => message.type === 'samples').reduce((sum, message) => sum + message.samples.length, 0), 48000 * 15);
  assert.equal(messages.filter(message => message.type === 'stopped').length, 1);
  assert.equal(messages.find(message => message.type === 'stopped').reason, 'max-duration');
});

test('immediate release produces a completed empty take and permits the next recording', () => {
  const { processor, messages, command } = worklet();
  command({ type: 'start', limitSeconds: 20 });
  command({ type: 'stop', reason: 'released' });
  command({ type: 'start', limitSeconds: 20 });
  processor.process([[new Float32Array(128).fill(0.25)]]);
  command({ type: 'stop', reason: 'released' });
  assert.equal(messages.filter(message => message.type === 'stopped').length, 2);
  assert.equal(messages.filter(message => message.type === 'samples').length, 1);
  assert.equal(messages.find(message => message.type === 'samples').samples.length, 128);
});

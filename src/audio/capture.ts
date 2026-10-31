import workletUrl from './capture.worklet.js?url';
import type { CaptureOptions, StopReason } from '../../shared/recording';
import { encodeWav } from '../../shared/wav';

interface CaptureCallbacks {
  onMeter: (rms: number, peak: number) => void;
  onStopped: (wav: ArrayBuffer | null, reason: StopReason) => void;
  onEnded: () => void;
  onError: (message: string) => void;
}

export class MicrophoneCapture {
  private chunks: Float32Array[] = [];
  private recording = false;
  private closed = false;
  private deviceChange = async () => {
    if (this.closed) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const actualId = this.settings.deviceId;
      if (!this.closed && actualId && !devices.some(device => device.kind === 'audioinput' && device.deviceId === actualId)) {
        this.callbacks.onEnded();
      }
    } catch { /* The explicit refresh action reports enumeration errors. */ }
  };

  private constructor(
    private stream: MediaStream,
    private context: AudioContext,
    private source: MediaStreamAudioSourceNode,
    private node: AudioWorkletNode,
    private callbacks: CaptureCallbacks,
  ) {
    node.port.onmessage = ({ data }) => {
      if (this.closed) return;
      if (data.type === 'meter') callbacks.onMeter(data.rms, data.peak);
      if (data.type === 'samples' && this.recording) this.chunks.push(data.samples);
      if (data.type === 'stopped' && this.recording) {
        this.recording = false;
        const chunks = this.chunks;
        this.chunks = [];
        const count = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        callbacks.onStopped(count ? encodeWav(chunks, context.sampleRate) : null, data.reason);
      }
    };
    node.onprocessorerror = () => callbacks.onError('Сбой обработки аудио. Отключите и снова включите микрофон.');
    stream.getAudioTracks()[0].onended = () => callbacks.onEnded();
    navigator.mediaDevices.addEventListener('devicechange', this.deviceChange);
    context.onstatechange = () => {
      if (!this.closed && context.state === 'suspended') {
        this.stop('blur');
        callbacks.onError('Аудиосистема приостановлена. Отключите и снова включите микрофон.');
      }
    };
  }

  static async open(options: CaptureOptions, callbacks: CaptureCallbacks) {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        deviceId: options.deviceId === 'default' ? undefined : { exact: options.deviceId },
        channelCount: { ideal: 1 },
        noiseSuppression: options.noiseSuppression,
        echoCancellation: options.echoCancellation,
        autoGainControl: options.autoGainControl,
      },
    });
    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      if (context.sampleRate < 8000 || context.sampleRate > 192000) throw new Error('Неподдерживаемая частота аудио.');
      await context.audioWorklet.addModule(workletUrl);
      const source = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, 'alias-capture');
      source.connect(node);
      node.connect(context.destination);
      await context.resume();
      if (stream.getAudioTracks()[0].readyState !== 'live') throw new Error('Микрофон отключился во время подключения.');
      return new MicrophoneCapture(stream, context, source, node, callbacks);
    } catch (error) {
      stream.getTracks().forEach(track => track.stop());
      if (context) await context.close();
      throw error;
    }
  }

  get label() { return this.stream.getAudioTracks()[0].label; }
  get settings() { return this.stream.getAudioTracks()[0].getSettings(); }
  get sampleRate() { return this.context.sampleRate; }

  start(limitSeconds: 15 | 20) {
    if (this.closed || this.recording || this.context.state !== 'running') return false;
    this.chunks = [];
    this.recording = true;
    this.node.port.postMessage({ type: 'start', limitSeconds });
    return true;
  }

  stop(reason: StopReason) {
    if (this.recording && !this.closed) this.node.port.postMessage({ type: 'stop', reason });
  }

  async close() {
    this.closed = true;
    this.recording = false;
    this.chunks = [];
    navigator.mediaDevices.removeEventListener('devicechange', this.deviceChange);
    this.stream.getTracks().forEach(track => { track.onended = null; track.stop(); });
    this.source.disconnect();
    this.node.disconnect();
    this.node.port.close();
    await this.context.close();
  }
}

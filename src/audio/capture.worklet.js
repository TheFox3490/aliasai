/* Runs on the audio thread. No samples are retained outside a PTT recording. */
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.meterFrames = 0;
    this.meterEnergy = 0;
    this.meterPeak = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'start' && !this.recording) {
        this.recording = true;
        this.frames = 0;
        this.limit = Math.floor(sampleRate * data.limitSeconds);
        this.chunk = new Float32Array(4096);
        this.offset = 0;
      } else if (data.type === 'stop') {
        this.finish(data.reason);
      }
    };
  }

  flush() {
    if (!this.offset) return;
    const samples = this.chunk.slice(0, this.offset);
    this.port.postMessage({ type: 'samples', samples }, [samples.buffer]);
    this.offset = 0;
  }

  finish(reason) {
    if (!this.recording) return;
    this.recording = false;
    this.flush();
    this.port.postMessage({ type: 'stopped', reason });
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i] / channels.length;
      this.meterEnergy += value * value;
      this.meterPeak = Math.max(this.meterPeak, Math.abs(value));
      this.meterFrames++;
      if (this.recording) {
        this.chunk[this.offset++] = value;
        this.frames++;
        if (this.offset === this.chunk.length) this.flush();
        if (this.frames >= this.limit) this.finish('max-duration');
      }
    }
    if (this.meterFrames >= sampleRate / 10) {
      this.port.postMessage({ type: 'meter', rms: Math.sqrt(this.meterEnergy / this.meterFrames), peak: this.meterPeak });
      this.meterFrames = 0;
      this.meterEnergy = 0;
      this.meterPeak = 0;
    }
    // The output remains zero: microphone monitoring must not feed the speakers.
    return true;
  }
}

registerProcessor('alias-capture', CaptureProcessor);

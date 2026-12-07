// Downsamples the microphone from the context's rate (iOS Safari fixes it, usually 48 kHz)
// to 16 kHz mono 16-bit PCM and posts 40 ms frames with their RMS level.
const TARGET_RATE = 16000;
const FRAME_SAMPLES = 640; // 40 ms at 16 kHz

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE;
    this.position = 0;
    this.frame = new Int16Array(FRAME_SAMPLES);
    this.filled = 0;
    this.sumSquares = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;

    // Average the source samples that fall into each output sample: a cheap low-pass that
    // keeps aliasing low enough for speech recognition.
    while (this.position < channel.length) {
      const start = Math.floor(this.position);
      const end = Math.min(channel.length, Math.floor(this.position + this.ratio));
      let sum = 0;
      for (let i = start; i < end; i++) sum += channel[i];
      const value = end > start ? sum / (end - start) : channel[start];
      const clamped = Math.max(-1, Math.min(1, value));
      this.frame[this.filled++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      this.sumSquares += clamped * clamped;
      if (this.filled === FRAME_SAMPLES) this.flush();
      this.position += this.ratio;
    }
    this.position -= channel.length;
    return true;
  }

  flush() {
    const rms = Math.sqrt(this.sumSquares / FRAME_SAMPLES);
    const pcm = this.frame.slice().buffer;
    this.port.postMessage({ pcm, rms }, [pcm]);
    this.filled = 0;
    this.sumSquares = 0;
  }
}

registerProcessor('capture-processor', CaptureProcessor);

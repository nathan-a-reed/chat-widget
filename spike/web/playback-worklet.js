// Plays 24 kHz mono 16-bit PCM from the agent at the context's rate through a ring buffer.
// A "flush" message empties it at once, for barge-in.
const SOURCE_RATE = 24000;
const BUFFER_SECONDS = 30;

class PlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(sampleRate * BUFFER_SECONDS);
    this.readIndex = 0;
    this.writeIndex = 0;
    this.step = SOURCE_RATE / sampleRate;
    this.carry = null;
    this.playing = false;
    this.port.onmessage = (event) => {
      if (event.data.type === 'flush') {
        this.readIndex = this.writeIndex;
        this.carry = null;
      } else if (event.data.type === 'pcm') {
        this.append(new Int16Array(event.data.pcm));
      }
    };
  }

  available() {
    return (this.writeIndex - this.readIndex + this.buffer.length) % this.buffer.length;
  }

  append(int16) {
    // Linear interpolation from 24 kHz to the context rate; `carry` holds the last sample of
    // the previous chunk so chunk boundaries do not click.
    const source = new Float32Array(int16.length + 1);
    source[0] = this.carry ?? int16[0] / 0x8000;
    for (let i = 0; i < int16.length; i++) source[i + 1] = int16[i] / 0x8000;
    for (let t = 0; t < int16.length; t += this.step) {
      const i = Math.floor(t);
      const fraction = t - i;
      this.buffer[this.writeIndex] = source[i] * (1 - fraction) + source[i + 1] * fraction;
      this.writeIndex = (this.writeIndex + 1) % this.buffer.length;
    }
    this.carry = source[source.length - 1];
  }

  process(_inputs, outputs) {
    const output = outputs[0][0];
    const hadAudio = this.available() > 0;
    for (let i = 0; i < output.length; i++) {
      if (this.readIndex === this.writeIndex) {
        output[i] = 0;
      } else {
        output[i] = this.buffer[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.buffer.length;
      }
    }
    if (hadAudio && !this.playing) this.port.postMessage({ type: 'started' });
    this.playing = hadAudio;
    return true;
  }
}

registerProcessor('playback-processor', PlaybackProcessor);

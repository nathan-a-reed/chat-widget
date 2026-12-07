import { MicrophoneError, type AudioIO } from './audio/audio-io.ts';

const frameSamples = 640;

/** AudioIO for tests: the test speaks into it and reads what the agent played. */
export class FakeAudio implements AudioIO {
  readonly played: Int16Array[] = [];
  flushes = 0;
  closed = false;
  private onCapture: ((pcm: Int16Array) => void) | undefined;
  private readonly microphone: 'granted' | MicrophoneError['reason'];

  constructor(microphone: 'granted' | MicrophoneError['reason'] = 'granted') {
    this.microphone = microphone;
  }

  open(onCapture: (pcm: Int16Array) => void): Promise<void> {
    if (this.microphone !== 'granted') {
      return Promise.reject(new MicrophoneError(this.microphone));
    }
    this.onCapture = onCapture;
    return Promise.resolve();
  }

  play(pcm: Int16Array): void {
    this.played.push(pcm);
  }

  flush(): void {
    this.flushes += 1;
  }

  close(): void {
    this.closed = true;
  }

  /** Captures 16 kHz audio in 40 ms frames, as the capture worklet does. */
  speak(audio: Int16Array): void {
    for (let offset = 0; offset < audio.length; offset += frameSamples) {
      this.onCapture?.(audio.slice(offset, offset + frameSamples));
    }
  }

  get playedSamples(): number {
    return this.played.reduce((total, pcm) => total + pcm.length, 0);
  }
}

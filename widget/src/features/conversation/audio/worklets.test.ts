import { beforeEach, describe, expect, it } from 'vitest';

interface Port {
  readonly posted: unknown[];
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
}

interface Processor {
  readonly port: Port;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

/** The AudioWorkletGlobalScope the worklets run in, enough to construct their processors. */
const scope = vi.hoisted(() => {
  const processors = new Map<string, new () => Processor>();
  class AudioWorkletProcessor {
    readonly port = {
      posted: [] as unknown[],
      onmessage: null,
      postMessage(message: unknown) {
        this.posted.push(message);
      },
    };
  }
  Object.assign(globalThis, {
    AudioWorkletProcessor,
    sampleRate: 48000,
    registerProcessor: (name: string, processor: new () => Processor) => {
      processors.set(name, processor);
    },
  });
  return {
    create(name: string, rate: number): Processor {
      Object.assign(globalThis, { sampleRate: rate });
      const Processor = processors.get(name);
      if (!Processor) {
        throw new Error(`${name} is not registered`);
      }
      return new Processor();
    },
  };
});

import { vi } from 'vitest';
import './capture-worklet.js';
import './playback-worklet.js';

const renderQuantum = 128;

function feed(processor: Processor, samples: Float32Array): void {
  for (let offset = 0; offset < samples.length; offset += renderQuantum) {
    processor.process([[samples.subarray(offset, offset + renderQuantum)]], [[]]);
  }
}

function render(processor: Processor, quanta: number): Float32Array {
  const output = new Float32Array(quanta * renderQuantum);
  for (let quantum = 0; quantum < quanta; quantum++) {
    processor.process(
      [],
      [[output.subarray(quantum * renderQuantum, (quantum + 1) * renderQuantum)]],
    );
  }
  return output;
}

function frames(processor: Processor): Int16Array[] {
  return processor.port.posted.map(
    (message) => new Int16Array((message as { pcm: ArrayBuffer }).pcm),
  );
}

describe('capture worklet', () => {
  it('posts 40 ms frames of 16 kHz PCM from a 48 kHz microphone', () => {
    const capture = scope.create('capture-processor', 48000);

    feed(capture, new Float32Array(48000 / 25).fill(0.5));

    expect(frames(capture)).toHaveLength(1);
    expect(frames(capture)[0]).toHaveLength(640);
    expect(frames(capture)[0]?.every((sample) => Math.abs(sample - 0.5 * 0x7fff) <= 1)).toBe(true);
    expect(capture.port.posted[0]).toMatchObject({ rms: 0.5 });
  });

  it('keeps 16 kHz at a rate that does not divide evenly', () => {
    const capture = scope.create('capture-processor', 44100);

    feed(capture, new Float32Array(44100).fill(0.25));

    expect(frames(capture)).toHaveLength(16000 / 640);
  });
});

describe('playback worklet', () => {
  let playback: Processor;

  beforeEach(() => {
    playback = scope.create('playback-processor', 48000);
  });

  function play(samples: number, value: number) {
    const pcm = new Int16Array(samples).fill(value);
    playback.port.onmessage?.({ data: { type: 'pcm', pcm: pcm.buffer } });
  }

  it('plays 24 kHz agent audio at the context rate', () => {
    play(2400, 0x4000);

    const output = render(playback, 60);

    const audible = output.filter((sample) => sample !== 0);
    expect(audible).toHaveLength(4800);
    expect(audible.every((sample) => sample === 0.5)).toBe(true);
  });

  it('drops unplayed audio on flush', () => {
    play(2400, 0x4000);
    render(playback, 1);

    playback.port.onmessage?.({ data: { type: 'flush' } });

    expect(render(playback, 60).every((sample) => sample === 0)).toBe(true);
  });
});

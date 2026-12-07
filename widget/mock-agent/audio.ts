import { readFileSync } from 'node:fs';

export const inputSampleRate = 16_000;
export const outputSampleRate = 24_000;

/** Same threshold as the spike's voice detection: RMS of samples scaled to -1..1. */
const voiceThreshold = 0.02;

export function isVoiced(samples: Int16Array): boolean {
  if (samples.length === 0) {
    return false;
  }
  let sumOfSquares = 0;
  for (const sample of samples) {
    sumOfSquares += (sample / 32768) ** 2;
  }
  return Math.sqrt(sumOfSquares / samples.length) >= voiceThreshold;
}

export function tone(seconds: number, frequency: number, sampleRate: number): Int16Array {
  return Int16Array.from({ length: Math.round(seconds * sampleRate) }, (_, index) =>
    Math.round(8000 * Math.sin((2 * Math.PI * frequency * index) / sampleRate)),
  );
}

/** Reads a WAV file of 16-bit PCM, mono, 24 kHz: the agent's output format. */
export function readReplyWav(path: string): Int16Array {
  const file = readFileSync(path);
  if (file.toString('ascii', 0, 4) !== 'RIFF' || file.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${path} is not a WAV file`);
  }
  let offset = 12;
  let formatChecked = false;
  while (offset + 8 <= file.length) {
    const chunkId = file.toString('ascii', offset, offset + 4);
    const chunkSize = file.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (chunkId === 'fmt ') {
      const format = file.readUInt16LE(body);
      const channels = file.readUInt16LE(body + 2);
      const sampleRate = file.readUInt32LE(body + 4);
      const bitsPerSample = file.readUInt16LE(body + 14);
      if (
        format !== 1 ||
        channels !== 1 ||
        sampleRate !== outputSampleRate ||
        bitsPerSample !== 16
      ) {
        throw new Error(`${path} must be 16-bit PCM, mono, ${String(outputSampleRate)} Hz`);
      }
      formatChecked = true;
    } else if (chunkId === 'data') {
      if (!formatChecked) {
        throw new Error(`${path} has no format chunk before its data`);
      }
      const samples = new Int16Array(Math.floor(chunkSize / 2));
      for (let index = 0; index < samples.length; index++) {
        samples[index] = file.readInt16LE(body + index * 2);
      }
      return samples;
    }
    offset = body + chunkSize + (chunkSize % 2);
  }
  throw new Error(`${path} has no audio data`);
}

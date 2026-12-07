import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isVoiced, readReplyWav } from './audio.ts';

function wav(samples: number[], { sampleRate = 24_000, channels = 1 } = {}): string {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  const path = join(mkdtempSync(join(tmpdir(), 'mock-agent-')), 'reply.wav');
  writeFileSync(path, Buffer.concat([header, data]));
  return path;
}

describe('readReplyWav', () => {
  it('reads the samples of a 24 kHz mono 16-bit file', () => {
    expect(readReplyWav(wav([0, 1000, -1000, 32767]))).toEqual(
      Int16Array.from([0, 1000, -1000, 32767]),
    );
  });

  it('rejects a file at another sample rate', () => {
    expect(() => readReplyWav(wav([0], { sampleRate: 16_000 }))).toThrow(/24000 Hz/);
  });

  it('rejects a stereo file', () => {
    expect(() => readReplyWav(wav([0, 0], { channels: 2 }))).toThrow(/mono/);
  });
});

describe('isVoiced', () => {
  it('treats silence as unvoiced and a clear tone as voiced', () => {
    expect(isVoiced(new Int16Array(640))).toBe(false);
    expect(isVoiced(new Int16Array(640).fill(3000))).toBe(true);
  });
});

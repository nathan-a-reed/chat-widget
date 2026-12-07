import { describe, expect, it } from 'vitest';
import examples from '../../../protocol/examples.json';
import {
  ProtocolError,
  audioMessage,
  endMessage,
  isValidClientMessage,
  parseServerMessage,
  startMessage,
} from './codec.ts';
import { decodePcm, encodePcm } from './pcm.ts';

const entries = (group: Record<string, unknown>) => Object.entries(group);

describe('contract examples', () => {
  it.each(entries(examples.server.valid))('parses the valid server message: %s', (_, message) => {
    expect(parseServerMessage(JSON.stringify(message))).toEqual(message);
  });

  it.each(entries(examples.server.invalid))('rejects the server message: %s', (_, message) => {
    expect(() => parseServerMessage(JSON.stringify(message))).toThrow(ProtocolError);
  });

  it.each(entries(examples.client.valid))('accepts the client message: %s', (_, message) => {
    expect(isValidClientMessage(message)).toBe(true);
  });

  it.each(entries(examples.client.invalid))('rejects the client message: %s', (_, message) => {
    expect(isValidClientMessage(message)).toBe(false);
  });
});

describe('parseServerMessage', () => {
  it('rejects a frame that is not JSON', () => {
    expect(() => parseServerMessage('{type: ready')).toThrow(/not JSON/);
  });
});

describe('client message builders', () => {
  it.each([
    ['start', startMessage()],
    ['audio', audioMessage(new Int16Array(640))],
    ['end', endMessage()],
  ])('builds a schema-valid %s message', (_, message) => {
    expect(isValidClientMessage(message)).toBe(true);
  });

  it('rejects an audio frame longer than 128 ms', () => {
    expect(isValidClientMessage(audioMessage(new Int16Array(2400)))).toBe(false);
  });
});

describe('PCM encoding', () => {
  it('round-trips samples, including negative and extreme values', () => {
    const samples = Int16Array.from([0, 1, -1, 32767, -32768, 1200]);
    expect(decodePcm(encodePcm(samples))).toEqual(samples);
  });

  it('encodes samples as little-endian bytes', () => {
    expect(encodePcm(Int16Array.from([1]))).toBe(btoa('\x01\x00'));
  });
});

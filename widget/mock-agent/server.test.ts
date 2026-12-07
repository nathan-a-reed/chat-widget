import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  audioMessage,
  endMessage,
  parseServerMessage,
  startMessage,
} from '../src/protocol/codec.ts';
import type { ServerMessage } from '../src/protocol/messages.ts';
import { inputSampleRate, outputSampleRate, tone } from './audio.ts';
import { startMockAgent, type MockAgent } from './server.ts';

/** A WebSocket client that parses every frame with the widget's own protocol parser. */
async function connect(url: string) {
  const socket = new WebSocket(url);
  const received: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  socket.addEventListener('message', (event: MessageEvent<string>) => {
    received.push(parseServerMessage(event.data));
    waiters.splice(0).forEach((wake) => {
      wake();
    });
  });
  const closed = new Promise<number>((resolve) => {
    socket.addEventListener('close', (event) => {
      resolve(event.code);
    });
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });

  const until = async (predicate: (message: ServerMessage) => boolean) => {
    while (!received.some(predicate)) {
      await new Promise<void>((wake) => waiters.push(wake));
    }
  };
  const send = (message: object) => {
    socket.send(JSON.stringify(message));
  };
  return { received, until, send, closed };
}

describe('mock agent server', () => {
  let agent: MockAgent;

  beforeEach(async () => {
    agent = await startMockAgent({
      port: 0,
      replyAudio: tone(0.5, 440, outputSampleRate),
      maxDurationSeconds: 600,
    });
  });

  afterEach(async () => {
    await agent.close();
  });

  it('holds a conversation whose every message matches the protocol', async () => {
    const client = await connect(agent.url);
    client.send(startMessage());
    await client.until((m) => m.type === 'ready');

    const speech = tone(0.5, 220, inputSampleRate);
    const pause = new Int16Array(0.6 * inputSampleRate);
    for (const audio of [speech, pause]) {
      for (let offset = 0; offset < audio.length; offset += 640) {
        client.send(audioMessage(audio.subarray(offset, offset + 640)));
      }
    }
    await client.until((m) => m.type === 'transcript' && m.role === 'assistant' && m.final);
    client.send(endMessage());

    expect(await client.closed).toBe(1000);
    expect(client.received.map((m) => m.type)).toEqual([
      'ready',
      'transcript',
      'transcript',
      'audio',
      'transcript',
      'end',
    ]);
  });

  it('closes a connection that asks for an unknown scenario', async () => {
    const client = await connect(`${agent.url}?scenario=nonexistent`);
    expect(await client.closed).toBe(1008);
  });

  it('treats a binary frame as a bad request', async () => {
    const socket = new WebSocket(agent.url);
    const closed = new Promise<number>((resolve) => {
      socket.addEventListener('close', (event) => {
        resolve(event.code);
      });
    });
    await new Promise((resolve) => {
      socket.addEventListener('open', resolve);
    });
    socket.send(new Uint8Array([1, 2, 3]));
    expect(await closed).toBe(1008);
  });
});

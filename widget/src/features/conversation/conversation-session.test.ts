import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { inputSampleRate, outputSampleRate, tone } from '../../../mock-agent/audio.ts';
import { startMockAgent, type MockAgent } from '../../../mock-agent/server.ts';
import { ConversationSession } from './conversation-session.ts';
import type { ConversationState } from './conversation-state.ts';
import { FakeAudio } from './fake-audio.ts';
import { SessionRefused } from './session-refused.ts';

const replyAudio = tone(0.5, 440, outputSampleRate);
const speech = tone(0.5, 220, inputSampleRate);
const pause = new Int16Array(0.6 * inputSampleRate);

function until(
  session: ConversationSession,
  status: ConversationState['status'],
): Promise<ConversationState> {
  return new Promise((resolve) => {
    const check = () => {
      const state = session.getState();
      if (state.status === status) {
        unsubscribe();
        resolve(state);
      }
    };
    const unsubscribe = session.subscribe(check);
    check();
  });
}

describe('conversation session with the mock agent', () => {
  let agent: MockAgent;
  let audio: FakeAudio;

  beforeEach(async () => {
    agent = await startMockAgent({ port: 0, replyAudio, maxDurationSeconds: 600 });
    audio = new FakeAudio();
  });

  afterEach(async () => {
    await agent.close();
  });

  function sessionFor(scenario?: string) {
    const url = scenario === undefined ? agent.url : `${agent.url}?scenario=${scenario}`;
    return new ConversationSession({
      createAudio: () => audio,
      requestSessionUrl: () => Promise.resolve(url),
    });
  }

  async function startLive(session: ConversationSession) {
    session.start();
    await until(session, 'live');
  }

  it('holds a conversation: sends the visitor’s speech and plays the reply', async () => {
    const session = sessionFor();
    await startLive(session);

    audio.speak(speech);
    audio.speak(pause);
    await vi.waitFor(() => {
      expect(audio.playedSamples).toBe(replyAudio.length);
    });
    session.end();

    expect(await until(session, 'ended')).toEqual({ status: 'ended', reason: 'visitor_ended' });
    expect(audio.closed).toBe(true);
  });

  it('flushes unplayed agent audio when the agent is interrupted', async () => {
    const session = sessionFor();
    await startLive(session);
    audio.speak(speech);
    audio.speak(pause);
    await vi.waitFor(() => {
      expect(audio.playedSamples).toBeGreaterThan(0);
    });

    audio.speak(speech.subarray(0, 640));

    await vi.waitFor(() => {
      expect(audio.flushes).toBe(1);
    });
  });

  it('ends when the agent ends the conversation', async () => {
    const session = sessionFor();
    await startLive(session);

    audio.speak(new Int16Array(60 * inputSampleRate));

    expect(await until(session, 'ended')).toEqual({ status: 'ended', reason: 'idle' });
  });

  it('shows the limit and when it resets in the limit_reached scenario', async () => {
    const session = sessionFor('limit_reached');
    await startLive(session);

    audio.speak(speech);
    audio.speak(pause);

    expect(await until(session, 'limit-reached')).toEqual({
      status: 'limit-reached',
      limit: 'visitor_window',
      resetsAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/) as unknown,
    });
    expect(audio.closed).toBe(true);
  });

  it.each(['model_unavailable', 'session_unavailable'] as const)(
    'fails with the agent’s error code in the %s scenario',
    async (scenario) => {
      const session = sessionFor(scenario);

      session.start();

      expect(await until(session, 'error')).toEqual({ status: 'error', failure: scenario });
      expect(audio.closed).toBe(true);
    },
  );

  it('fails with connection_lost when the agent goes away mid-conversation', async () => {
    const departing = await startMockAgent({ port: 0, replyAudio, maxDurationSeconds: 600 });
    const session = new ConversationSession({
      createAudio: () => audio,
      requestSessionUrl: () => Promise.resolve(departing.url),
    });
    await startLive(session);

    await departing.close();

    expect(await until(session, 'error')).toEqual({ status: 'error', failure: 'connection_lost' });
  });

  it('stops at once when the visitor cancels while the microphone is requested', async () => {
    const requestSessionUrl = vi.fn(() => Promise.resolve(agent.url));
    const session = new ConversationSession({ createAudio: () => audio, requestSessionUrl });

    session.start();
    session.end();
    await new Promise((resolve) => setImmediate(resolve));

    expect(session.getState()).toEqual({ status: 'ended', reason: 'visitor_ended' });
    expect(audio.closed).toBe(true);
    expect(requestSessionUrl).not.toHaveBeenCalled();
  });
});

describe('conversation session without an agent', () => {
  it('shows mic-denied and does not connect when the microphone is refused', async () => {
    const requestSessionUrl = vi.fn(() => Promise.resolve('ws://127.0.0.1:9/ws'));
    const session = new ConversationSession({
      createAudio: () => new FakeAudio('denied'),
      requestSessionUrl,
    });

    session.start();

    expect(await until(session, 'mic-denied')).toEqual({ status: 'mic-denied' });
    expect(requestSessionUrl).not.toHaveBeenCalled();
  });

  it('fails with microphone_unavailable when there is no microphone', async () => {
    const session = new ConversationSession({
      createAudio: () => new FakeAudio('unavailable'),
      requestSessionUrl: () => Promise.resolve('ws://127.0.0.1:9/ws'),
    });

    session.start();

    expect(await until(session, 'error')).toEqual({
      status: 'error',
      failure: 'microphone_unavailable',
    });
  });

  it('fails with connection_failed when no session URL can be had', async () => {
    const audio = new FakeAudio();
    const session = new ConversationSession({
      createAudio: () => audio,
      requestSessionUrl: () => Promise.reject(new Error('offline')),
    });

    session.start();

    expect(await until(session, 'error')).toEqual({
      status: 'error',
      failure: 'connection_failed',
    });
    expect(audio.closed).toBe(true);
  });

  it('shows the limit that refused the session and releases the microphone', async () => {
    const audio = new FakeAudio();
    const session = new ConversationSession({
      createAudio: () => audio,
      requestSessionUrl: () =>
        Promise.reject(
          new SessionRefused({
            type: 'limit-reached',
            limit: 'global_month',
            resetsAt: '2027-01-01T00:00:00Z',
          }),
        ),
    });

    session.start();

    expect(await until(session, 'limit-reached')).toEqual({
      status: 'limit-reached',
      limit: 'global_month',
      resetsAt: '2027-01-01T00:00:00Z',
    });
    expect(audio.closed).toBe(true);
  });

  it('fails with unexpected_message when the agent breaks the protocol', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    server.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'ready' }));
    });
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const session = new ConversationSession({
      createAudio: () => new FakeAudio(),
      requestSessionUrl: () => Promise.resolve(`ws://127.0.0.1:${String(port)}`),
    });

    session.start();

    expect(await until(session, 'error')).toEqual({
      status: 'error',
      failure: 'unexpected_message',
    });
    await new Promise((resolve) => {
      server.close(resolve);
    });
  });
});

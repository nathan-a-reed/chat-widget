import { describe, expect, it } from 'vitest';
import { audioMessage, endMessage, startMessage } from '../src/protocol/codec.ts';
import type { ServerMessage } from '../src/protocol/messages.ts';
import { inputSampleRate, tone } from './audio.ts';
import { MockConversation, type Scenario } from './mock-conversation.ts';

const frameSamples = 640;

function setUp(scenario: Scenario = 'reply', replySeconds = 1) {
  const sent: ServerMessage[] = [];
  const closes: number[] = [];
  const conversation = new MockConversation({
    scenario,
    replyAudio: new Int16Array(replySeconds * 24_000),
    maxDurationSeconds: 600,
    idleSeconds: 2,
    now: () => new Date('2026-12-07T12:00:00.500Z'),
    send: (message) => sent.push(message),
    close: (code) => closes.push(code),
  });
  const receive = (message: object) => {
    conversation.receive(JSON.stringify(message));
  };
  const say = (seconds: number, voiced: boolean) => {
    const audio = voiced
      ? tone(seconds, 220, inputSampleRate)
      : new Int16Array(seconds * inputSampleRate);
    for (let offset = 0; offset < audio.length; offset += frameSamples) {
      receive(audioMessage(audio.subarray(offset, offset + frameSamples)));
    }
  };
  return { conversation, sent, closes, receive, say, types: () => sent.map((m) => m.type) };
}

describe('MockConversation', () => {
  it('answers start with ready', () => {
    const { sent, receive } = setUp();
    receive(startMessage());
    expect(sent).toEqual([{ type: 'ready', maxDurationSeconds: 600 }]);
  });

  it('refuses audio before start with bad_request and close code 1008', () => {
    const { sent, closes, receive } = setUp();
    receive(audioMessage(new Int16Array(frameSamples)));
    expect(sent).toEqual([expect.objectContaining({ type: 'error', code: 'bad_request' })]);
    expect(closes).toEqual([1008]);
  });

  it('refuses a message the schema does not allow', () => {
    const { sent, closes, receive } = setUp();
    receive(startMessage());
    receive({ type: 'audio', data: 'not base64!' });
    expect(sent.at(-1)).toMatchObject({ type: 'error', code: 'bad_request' });
    expect(closes).toEqual([1008]);
  });

  it('replies once the visitor pauses after speaking', () => {
    const { types, receive, say } = setUp();
    receive(startMessage());
    say(1, true);
    say(0.6, false);
    expect(types()).toEqual(['ready', 'transcript', 'transcript', 'audio', 'transcript']);
  });

  it('does not reply while the visitor keeps speaking', () => {
    const { types, receive, say } = setUp();
    receive(startMessage());
    say(3, true);
    expect(types()).toEqual(['ready']);
  });

  it('splits long replies into audio messages of at most one second', () => {
    const { sent, receive, say } = setUp('reply', 2.5);
    receive(startMessage());
    say(0.5, true);
    say(0.6, false);
    expect(sent.filter((m) => m.type === 'audio')).toHaveLength(3);
  });

  it('reports an interruption when the visitor speaks during the reply', () => {
    const { types, receive, say } = setUp('reply', 2);
    receive(startMessage());
    say(0.5, true);
    say(0.6, false);
    say(0.2, true);
    expect(types().at(-1)).toBe('interrupted');
  });

  it('does not report an interruption once the reply has finished playing', () => {
    const { types, receive, say } = setUp('reply', 1);
    receive(startMessage());
    say(0.5, true);
    say(0.6, false);
    say(1.2, false);
    say(0.2, true);
    expect(types()).not.toContain('interrupted');
  });

  it('ends an idle conversation after the idle time of silence', () => {
    const { sent, closes, receive, say } = setUp();
    receive(startMessage());
    say(2, false);
    expect(sent.at(-1)).toEqual({ type: 'end', reason: 'idle' });
    expect(closes).toEqual([1000]);
  });

  it('ends the conversation when the visitor sends end', () => {
    const { sent, closes, receive } = setUp();
    receive(startMessage());
    receive(endMessage());
    expect(sent.at(-1)).toEqual({ type: 'end', reason: 'visitor_ended' });
    expect(closes).toEqual([1000]);
  });

  it('ends with max_duration when the conversation expires', () => {
    const { conversation, sent, receive } = setUp();
    receive(startMessage());
    conversation.expire();
    expect(sent.at(-1)).toEqual({ type: 'end', reason: 'max_duration' });
  });

  it('sends limit_reached after the first reply in the limit scenario', () => {
    const { sent, receive, say } = setUp('limit_reached');
    receive(startMessage());
    say(0.5, true);
    say(0.6, false);
    expect(sent.slice(-2)).toEqual([
      { type: 'limit_reached', limit: 'visitor_window', resetsAt: '2026-12-07T17:00:00Z' },
      { type: 'end', reason: 'limit_reached' },
    ]);
  });

  it.each([
    ['model_unavailable', 1011],
    ['session_unavailable', 1008],
  ] as const)('answers start with the %s error', (scenario, closeCode) => {
    const { sent, closes, receive } = setUp(scenario);
    receive(startMessage());
    expect(sent).toEqual([expect.objectContaining({ type: 'error', code: scenario })]);
    expect(closes).toEqual([closeCode]);
  });

  it('ignores messages after the conversation has ended', () => {
    const { sent, receive } = setUp();
    receive(startMessage());
    receive(endMessage());
    receive(startMessage());
    expect(sent).toHaveLength(2);
  });
});

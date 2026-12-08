import { describe, expect, it } from 'vitest';
import {
  initialState,
  nextState,
  type ConversationEvent,
  type ConversationState,
} from './conversation-state.ts';

function run(...events: ConversationEvent[]): ConversationState {
  return events.reduce(nextState, initialState);
}

const live: ConversationEvent[] = [
  { type: 'start' },
  { type: 'microphone-ready' },
  { type: 'ready' },
];

describe('conversation states', () => {
  it('moves from idle through the microphone and connection to live', () => {
    expect(run({ type: 'start' })).toEqual({ status: 'requesting-mic' });
    expect(run({ type: 'start' }, { type: 'microphone-ready' })).toEqual({
      status: 'connecting',
    });
    expect(run(...live)).toEqual({ status: 'live' });
  });

  it('ends with the reason the agent gives', () => {
    expect(run(...live, { type: 'ended', reason: 'idle' })).toEqual({
      status: 'ended',
      reason: 'idle',
    });
  });

  it('shows mic-denied when the microphone is refused', () => {
    expect(run({ type: 'start' }, { type: 'microphone-denied' })).toEqual({
      status: 'mic-denied',
    });
  });

  it('keeps the limit when the end that follows it arrives', () => {
    const limit: ConversationEvent = {
      type: 'limit-reached',
      limit: 'visitor_window',
      resetsAt: '2026-12-07T18:00:00Z',
    };
    expect(run(...live, limit, { type: 'ended', reason: 'limit_reached' })).toEqual({
      status: 'limit-reached',
      limit: 'visitor_window',
      resetsAt: '2026-12-07T18:00:00Z',
    });
  });

  it('accepts a limit before the agent is ready', () => {
    expect(
      run(
        { type: 'start' },
        { type: 'microphone-ready' },
        { type: 'limit-reached', limit: 'global_day', resetsAt: null },
      ),
    ).toEqual({ status: 'limit-reached', limit: 'global_day', resetsAt: null });
  });

  it('keeps the first failure when the connection then closes', () => {
    expect(
      run(
        ...live,
        { type: 'failed', failure: 'model_unavailable' },
        { type: 'failed', failure: 'connection_lost' },
      ),
    ).toEqual({ status: 'error', failure: 'model_unavailable' });
  });

  it('ignores agent messages that arrive before the microphone is ready', () => {
    expect(run({ type: 'start' }, { type: 'ready' })).toEqual({ status: 'requesting-mic' });
  });

  it('ignores a second start while a conversation is running', () => {
    expect(run(...live, { type: 'start' })).toEqual({ status: 'live' });
  });

  it('starts again after a conversation ends or fails', () => {
    expect(run(...live, { type: 'ended', reason: 'visitor_ended' }, { type: 'start' })).toEqual({
      status: 'requesting-mic',
    });
    expect(run(...live, { type: 'failed', failure: 'internal' }, { type: 'start' })).toEqual({
      status: 'requesting-mic',
    });
  });
});

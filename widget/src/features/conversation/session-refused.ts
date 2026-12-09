import type { ConversationEvent } from './conversation-state.ts';

/** What a refused session shows: a limit, a pause, or a failure. */
export type RefusalEvent = Extract<
  ConversationEvent,
  { type: 'limit-reached' | 'ended' | 'failed' }
>;

/** The service declined to start a conversation, for a reason the visitor should see. */
export class SessionRefused extends Error {
  readonly event: RefusalEvent;

  constructor(event: RefusalEvent) {
    super(`The session was refused: ${event.type}`);
    this.name = 'SessionRefused';
    this.event = event;
  }
}

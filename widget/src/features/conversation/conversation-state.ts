import type { EndReason, ErrorCode, Limit } from '../../protocol/messages.ts';

/** Why a conversation failed: an agent error code or a failure the frame detects itself. */
export type Failure =
  | ErrorCode
  | 'audio_unavailable'
  | 'microphone_unavailable'
  | 'connection_failed'
  | 'site_not_allowed'
  | 'connection_lost'
  | 'unexpected_message';

export type ConversationState =
  | { readonly status: 'idle' }
  | { readonly status: 'requesting-mic' }
  | { readonly status: 'connecting' }
  | { readonly status: 'live' }
  | { readonly status: 'ended'; readonly reason: EndReason }
  | { readonly status: 'mic-denied' }
  | { readonly status: 'limit-reached'; readonly limit: Limit; readonly resetsAt: string | null }
  | { readonly status: 'error'; readonly failure: Failure };

export type ConversationEvent =
  | { readonly type: 'start' }
  | { readonly type: 'microphone-ready' }
  | { readonly type: 'microphone-denied' }
  | { readonly type: 'ready' }
  | { readonly type: 'limit-reached'; readonly limit: Limit; readonly resetsAt: string | null }
  | { readonly type: 'ended'; readonly reason: EndReason }
  | { readonly type: 'failed'; readonly failure: Failure };

export const initialState: ConversationState = { status: 'idle' };

/** True while a conversation is starting or running and holds the microphone or a connection. */
export function isActive(state: ConversationState): boolean {
  return (
    state.status === 'requesting-mic' || state.status === 'connecting' || state.status === 'live'
  );
}

/**
 * The conversation states from the design. Events that do not apply to the current state are
 * ignored, so a late message from a closing connection cannot reopen a finished conversation.
 */
export function nextState(state: ConversationState, event: ConversationEvent): ConversationState {
  switch (event.type) {
    case 'start':
      return isActive(state) ? state : { status: 'requesting-mic' };
    case 'microphone-ready':
      return state.status === 'requesting-mic' ? { status: 'connecting' } : state;
    case 'microphone-denied':
      return state.status === 'requesting-mic' ? { status: 'mic-denied' } : state;
    case 'ready':
      return state.status === 'connecting' ? { status: 'live' } : state;
    case 'limit-reached':
      return state.status === 'connecting' || state.status === 'live'
        ? { status: 'limit-reached', limit: event.limit, resetsAt: event.resetsAt }
        : state;
    case 'ended':
      return isActive(state) ? { status: 'ended', reason: event.reason } : state;
    case 'failed':
      return isActive(state) ? { status: 'error', failure: event.failure } : state;
  }
}

import type { Failure } from '../features/conversation/conversation-state.ts';
import type { EndReason, Limit } from '../protocol/messages.ts';

/** Every string the frame shows, so a locale is one object. */
export interface Messages {
  readonly locale: string;
  readonly title: string;
  readonly status: {
    readonly idle: string;
    readonly requestingMic: string;
    readonly connecting: string;
    readonly live: string;
    readonly micDenied: string;
  };
  readonly ended: Readonly<Record<EndReason, string>>;
  readonly limits: Readonly<Record<Limit, string>>;
  readonly limitResets: (time: string) => string;
  readonly failures: Readonly<Record<Failure, string>>;
  readonly voice: {
    readonly label: string;
    readonly styles: Readonly<Record<'feminine' | 'masculine', string>>;
    readonly polyglot: string;
  };
  readonly actions: {
    readonly start: string;
    readonly cancel: string;
    readonly end: string;
    readonly startAgain: string;
    readonly tryAgain: string;
    readonly close: string;
  };
}

const usageLimit = 'Voice chat has reached its usage limit.';
const tryLater = 'Something went wrong on our side. Try again in a few minutes.';

export const en: Messages = {
  locale: 'en',
  title: 'Voice chat',
  status: {
    idle: 'Ask about this site out loud and hear the answer.',
    requestingMic: 'Allow microphone access to start.',
    connecting: 'Connecting…',
    live: 'Listening. Speak whenever you are ready.',
    micDenied:
      'Microphone access is blocked. Allow it in your browser’s site settings, then try again.',
  },
  ended: {
    visitor_ended: 'Conversation ended.',
    idle: 'The conversation ended because no one spoke for a while.',
    max_duration: 'The conversation reached its time limit.',
    limit_reached: usageLimit,
    service_paused: 'Voice chat is paused for now. Try again later.',
  },
  limits: {
    conversation: 'The conversation reached its time limit.',
    visitor_window: 'You have reached the limit for voice conversations.',
    visitor_month: 'You have reached this month’s limit for voice conversations.',
    network_window: 'Your network has reached the limit for voice conversations.',
    site_month: usageLimit,
    global_day: usageLimit,
    global_month: usageLimit,
  },
  limitResets: (time) => `You can start another conversation after ${time}.`,
  failures: {
    bad_request: 'The conversation stopped unexpectedly. Start again.',
    session_unavailable: 'The conversation link expired. Start again.',
    model_unavailable: 'The voice service is unavailable. Try again in a few minutes.',
    content_blocked: 'The conversation was ended because of its content.',
    internal: tryLater,
    audio_unavailable: 'Audio could not start in this browser.',
    microphone_unavailable: 'No microphone was found. Connect one and try again.',
    connection_failed:
      'Could not connect to the voice service. Check your connection and try again.',
    connection_lost: 'The connection was lost. Start again.',
    site_not_allowed: 'Voice chat is not set up for this site.',
    unexpected_message: tryLater,
  },
  voice: {
    label: 'Voice',
    styles: { feminine: 'feminine', masculine: 'masculine' },
    polyglot: 'multilingual',
  },
  actions: {
    start: 'Start conversation',
    cancel: 'Cancel',
    end: 'End conversation',
    startAgain: 'Start again',
    tryAgain: 'Try again',
    close: 'Close',
  },
};

/** Messages by locale. The frame uses English until the loader passes a locale. */
export const messages = { en } as const satisfies Readonly<Record<string, Messages>>;

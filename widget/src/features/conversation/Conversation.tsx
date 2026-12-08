import { useEffect, useSyncExternalStore } from 'react';
import type { Messages } from '../../i18n/messages.ts';
import type { ConversationSession } from './conversation-session.ts';
import type { ConversationState } from './conversation-state.ts';
import styles from './Conversation.module.css';

interface ConversationProps {
  readonly session: ConversationSession;
  readonly messages: Messages;
}

/** The conversation: what is happening now, and the one action that fits. */
export function Conversation({ session, messages }: ConversationProps) {
  const state = useSyncExternalStore(session.subscribe, session.getState);

  useEffect(
    () => () => {
      session.dispose();
    },
    [session],
  );

  const start = () => {
    session.start();
  };
  const end = () => {
    session.end();
  };

  return (
    <div className={styles.conversation} data-status={state.status}>
      <p className={styles.status} role="status">
        <span className={styles.indicator} aria-hidden="true" />
        {describe(state, messages)}
      </p>
      <Action state={state} messages={messages} onStart={start} onEnd={end} />
    </div>
  );
}

interface ActionProps {
  readonly state: ConversationState;
  readonly messages: Messages;
  readonly onStart: () => void;
  readonly onEnd: () => void;
}

function Action({ state, messages, onStart, onEnd }: ActionProps) {
  const { actions } = messages;
  switch (state.status) {
    case 'idle':
      return <Button label={actions.start} onClick={onStart} primary />;
    case 'requesting-mic':
    case 'connecting':
      return <Button label={actions.cancel} onClick={onEnd} />;
    case 'live':
      return <Button label={actions.end} onClick={onEnd} />;
    case 'mic-denied':
      return <Button label={actions.tryAgain} onClick={onStart} primary />;
    case 'limit-reached':
      // Other limits last longer than a conversation, so another start would be refused.
      return state.limit === 'conversation' ? (
        <Button label={actions.startAgain} onClick={onStart} primary />
      ) : null;
    case 'ended':
    case 'error':
      return <Button label={actions.startAgain} onClick={onStart} primary />;
  }
}

function Button({
  label,
  onClick,
  primary = false,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly primary?: boolean;
}) {
  return (
    <button
      type="button"
      className={styles.button}
      data-variant={primary ? 'primary' : 'secondary'}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function describe(state: ConversationState, messages: Messages): string {
  switch (state.status) {
    case 'idle':
      return messages.status.idle;
    case 'requesting-mic':
      return messages.status.requestingMic;
    case 'connecting':
      return messages.status.connecting;
    case 'live':
      return messages.status.live;
    case 'mic-denied':
      return messages.status.micDenied;
    case 'ended':
      return messages.ended[state.reason];
    case 'error':
      return messages.failures[state.failure];
    case 'limit-reached': {
      const limit = messages.limits[state.limit];
      if (state.resetsAt === null) {
        return limit;
      }
      const time = new Intl.DateTimeFormat(messages.locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(state.resetsAt));
      return `${limit} ${messages.limitResets(time)}`;
    }
  }
}

import { Conversation } from '../features/conversation/Conversation.tsx';
import type { ConversationSession } from '../features/conversation/conversation-session.ts';
import type { VoicePreference } from '../features/voice/voice-preference.ts';
import type { Messages } from '../i18n/messages.ts';
import styles from './App.module.css';

interface AppProps {
  readonly session: ConversationSession;
  readonly messages: Messages;
  readonly voice?: VoicePreference;
  /** Closes the panel; absent when the frame is not embedded by the loader. */
  readonly onClose?: () => void;
}

/** The conversation frame, which the loader script opens in an iframe. */
export function App({ session, messages, voice, onClose }: AppProps) {
  return (
    <main className={styles.frame} id="main" tabIndex={-1}>
      <header className={styles.header}>
        <h1 className={styles.title}>{messages.title}</h1>
        {onClose && (
          <button type="button" className={styles.close} onClick={onClose}>
            {messages.actions.close}
          </button>
        )}
      </header>
      <Conversation session={session} messages={messages} voice={voice} />
    </main>
  );
}

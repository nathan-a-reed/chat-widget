import { Conversation } from '../features/conversation/Conversation.tsx';
import type { ConversationSession } from '../features/conversation/conversation-session.ts';
import type { Messages } from '../i18n/messages.ts';
import styles from './App.module.css';

interface AppProps {
  readonly session: ConversationSession;
  readonly messages: Messages;
}

/** The conversation frame, which the loader script opens in an iframe. */
export function App({ session, messages }: AppProps) {
  return (
    <main className={styles.frame}>
      <h1 className={styles.title}>{messages.title}</h1>
      <Conversation session={session} messages={messages} />
    </main>
  );
}

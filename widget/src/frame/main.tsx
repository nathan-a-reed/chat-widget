import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserAudio } from '../features/conversation/audio/browser-audio.ts';
import { ConversationSession } from '../features/conversation/conversation-session.ts';
import { messages } from '../i18n/messages.ts';
import '../styles/frame.css';
import { App } from './App.tsx';
import { requestSessionUrl } from './session-url.ts';

const root = document.getElementById('root');
if (!root) {
  throw new Error('frame.html has no #root element');
}

const session = new ConversationSession({ createAudio: createBrowserAudio, requestSessionUrl });

createRoot(root).render(
  <StrictMode>
    <App session={session} messages={messages.en} />
  </StrictMode>,
);

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserAudio } from '../features/conversation/audio/browser-audio.ts';
import { ConversationSession } from '../features/conversation/conversation-session.ts';
import { frameStorage, VoicePreference } from '../features/voice/voice-preference.ts';
import { messages } from '../i18n/messages.ts';
import '../styles/frame.css';
import { App } from './App.tsx';
import { connectToHost, hostOriginFrom } from './host-connection.ts';
import { sessionUrlRequester } from './session-url.ts';

const root = document.getElementById('root');
if (!root) {
  throw new Error('frame.html has no #root element');
}

const hostOrigin = hostOriginFrom(window.location, window.parent !== window);
const voice = new VoicePreference(frameStorage());
const session = new ConversationSession({
  createAudio: createBrowserAudio,
  requestSessionUrl: sessionUrlRequester(hostOrigin, voice.get),
});
const host =
  hostOrigin === undefined
    ? undefined
    : connectToHost({
        parent: window.parent,
        hostOrigin,
        content: root,
        onOpened: () => {
          document.getElementById('main')?.focus();
        },
        // A hidden panel must not keep the microphone open.
        onClosed: () => {
          session.end();
        },
      });

createRoot(root).render(
  <StrictMode>
    <App
      session={session}
      messages={messages.en}
      voice={voice}
      onClose={
        host &&
        (() => {
          host.close();
        })
      }
    />
  </StrictMode>,
);

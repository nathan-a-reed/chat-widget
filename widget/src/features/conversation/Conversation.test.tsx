// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { inputSampleRate, outputSampleRate, tone } from '../../../mock-agent/audio.ts';
import { startMockAgent, type MockAgent } from '../../../mock-agent/server.ts';
import { en } from '../../i18n/messages.ts';
import { VoicePreference } from '../voice/voice-preference.ts';
import { ConversationSession } from './conversation-session.ts';
import { Conversation } from './Conversation.tsx';
import { FakeAudio } from './fake-audio.ts';

describe('Conversation', () => {
  let agent: MockAgent;

  beforeEach(async () => {
    // jsdom's WebSocket dispatches jsdom events on a Node EventTarget, which rejects them.
    vi.stubGlobal('WebSocket', WebSocket);
    agent = await startMockAgent({
      port: 0,
      replyAudio: tone(0.5, 440, outputSampleRate),
      maxDurationSeconds: 600,
    });
  });

  afterEach(async () => {
    cleanup();
    await agent.close();
    vi.unstubAllGlobals();
  });

  function renderConversation(audio: FakeAudio, scenario?: string, voice?: VoicePreference) {
    const url = scenario === undefined ? agent.url : `${agent.url}?scenario=${scenario}`;
    const session = new ConversationSession({
      createAudio: () => audio,
      requestSessionUrl: () => Promise.resolve(url),
    });
    render(<Conversation session={session} messages={en} voice={voice} />);
  }

  function status() {
    return screen.getByRole('status').textContent;
  }

  it('starts, goes live, and ends a conversation', async () => {
    const user = userEvent.setup();
    renderConversation(new FakeAudio());
    expect(status()).toBe(en.status.idle);

    await user.click(screen.getByRole('button', { name: en.actions.start }));
    const end = await screen.findByRole('button', { name: en.actions.end });
    expect(status()).toBe(en.status.live);
    await user.click(end);

    expect(await screen.findByRole('button', { name: en.actions.startAgain })).toBeDefined();
    expect(status()).toBe(en.ended.visitor_ended);
  });

  it('offers a choice of voice only between conversations', async () => {
    const user = userEvent.setup();
    renderConversation(new FakeAudio(), undefined, new VoicePreference(undefined));
    const picker = () => screen.queryByRole('combobox', { name: en.voice.label });
    expect(picker()).not.toBeNull();

    await user.click(screen.getByRole('button', { name: en.actions.start }));
    const end = await screen.findByRole('button', { name: en.actions.end });
    expect(picker()).toBeNull();
    await user.click(end);

    await screen.findByRole('button', { name: en.actions.startAgain });
    expect(picker()).not.toBeNull();
  });

  it('explains a blocked microphone and offers to try again', async () => {
    const user = userEvent.setup();
    renderConversation(new FakeAudio('denied'));

    await user.click(screen.getByRole('button', { name: en.actions.start }));

    expect(await screen.findByRole('button', { name: en.actions.tryAgain })).toBeDefined();
    expect(status()).toBe(en.status.micDenied);
  });

  it('shows the limit and when another conversation can start', async () => {
    const user = userEvent.setup();
    const audio = new FakeAudio();
    renderConversation(audio, 'limit_reached');
    await user.click(screen.getByRole('button', { name: en.actions.start }));
    await screen.findByRole('button', { name: en.actions.end });

    audio.speak(tone(0.5, 220, inputSampleRate));
    audio.speak(new Int16Array(0.6 * inputSampleRate));

    await screen.findByText(new RegExp(en.limits.visitor_window));
    const [resetsPrefix = ''] = en.limitResets('TIME').split('TIME');
    expect(status()).toContain(resetsPrefix);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(['model_unavailable', 'session_unavailable'] as const)(
    'shows a specific message in the %s scenario',
    async (scenario) => {
      const user = userEvent.setup();
      renderConversation(new FakeAudio(), scenario);

      await user.click(screen.getByRole('button', { name: en.actions.start }));

      expect(await screen.findByRole('button', { name: en.actions.startAgain })).toBeDefined();
      expect(status()).toBe(en.failures[scenario]);
    },
  );
});

// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationSession } from '../features/conversation/conversation-session.ts';
import { FakeAudio } from '../features/conversation/fake-audio.ts';
import { en } from '../i18n/messages.ts';
import { App } from './App.tsx';

function session() {
  return new ConversationSession({
    createAudio: () => new FakeAudio(),
    requestSessionUrl: () => Promise.reject(new Error('No agent in this test')),
  });
}

describe('App', () => {
  afterEach(() => {
    cleanup();
  });

  it('offers to close the panel when embedded', async () => {
    const onClose = vi.fn();
    render(<App session={session()} messages={en} onClose={onClose} />);

    await userEvent.click(screen.getByRole('button', { name: en.actions.close }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('has no close action when opened on its own', () => {
    render(<App session={session()} messages={en} />);

    expect(screen.queryByRole('button', { name: en.actions.close })).toBeNull();
  });
});

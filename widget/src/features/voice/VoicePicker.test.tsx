// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { en } from '../../i18n/messages.ts';
import { VoicePreference } from './voice-preference.ts';
import { VoicePicker } from './VoicePicker.tsx';

describe('VoicePicker', () => {
  afterEach(() => {
    cleanup();
  });

  it('lists the voices by language and marks those that speak every language', () => {
    render(<VoicePicker preference={new VoicePreference(undefined)} messages={en} />);

    const spanish = screen.getByRole('group', { name: 'Spanish (US)' });
    expect(within(spanish).getByRole('option', { name: 'Lupe, feminine' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Matthew, masculine, multilingual' })).toBeDefined();
  });

  it('keeps the voice the visitor selects', async () => {
    const preference = new VoicePreference(undefined);
    render(<VoicePicker preference={preference} messages={en} />);

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: en.voice.label }),
      'Carlos, masculine',
    );

    expect(preference.get()).toBe('carlos');
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: en.voice.label }).value).toBe(
      'carlos',
    );
  });
});

import { describe, expect, it } from 'vitest';
import { VoicePreference } from './voice-preference.ts';
import { defaultVoice } from './voices.ts';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

const blockedStorage = {
  getItem: (): string | null => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
};

describe('VoicePreference', () => {
  it('starts with the default voice on a first visit', () => {
    expect(new VoicePreference(memoryStorage()).get()).toBe(defaultVoice);
  });

  it('remembers the chosen voice for the next visit', () => {
    const storage = memoryStorage();
    new VoicePreference(storage).set('lupe');

    expect(new VoicePreference(storage).get()).toBe('lupe');
  });

  it('ignores a saved voice that is no longer offered', () => {
    const storage = memoryStorage({ 'chat-widget.voice': 'someone' });

    expect(new VoicePreference(storage).get()).toBe(defaultVoice);
  });

  it('refuses a voice that is not offered', () => {
    const preference = new VoicePreference(memoryStorage());
    preference.set('someone');

    expect(preference.get()).toBe(defaultVoice);
  });

  it('keeps the choice for this visit where the browser blocks storage', () => {
    const preference = new VoicePreference(blockedStorage);
    preference.set('lupe');

    expect(preference.get()).toBe('lupe');
  });
});

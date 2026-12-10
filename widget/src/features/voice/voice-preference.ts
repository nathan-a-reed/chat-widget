import { defaultVoice, isOfferedVoice } from './voices.ts';

type VoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

const storageKey = 'chat-widget.voice';

/** The browser's storage for the frame's origin, or none where the browser blocks it. */
export function frameStorage(): VoiceStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function readSaved(storage: VoiceStorage | undefined): string | null {
  try {
    return storage?.getItem(storageKey) ?? null;
  } catch {
    return null;
  }
}

/** The visitor's voice, kept for their next visit where the browser allows it. */
export class VoicePreference {
  readonly #storage: VoiceStorage | undefined;
  #voice: string;

  constructor(storage: VoiceStorage | undefined) {
    this.#storage = storage;
    const saved = readSaved(storage);
    this.#voice = isOfferedVoice(saved) ? saved : defaultVoice;
  }

  readonly get = (): string => this.#voice;

  readonly set = (voice: string): void => {
    if (!isOfferedVoice(voice)) {
      return;
    }
    this.#voice = voice;
    try {
      this.#storage?.setItem(storageKey, voice);
    } catch {
      // Without storage the choice lasts until the frame closes.
    }
  };
}

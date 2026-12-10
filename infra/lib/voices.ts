import { readFileSync } from 'node:fs';

/** The voices a visitor may choose, from `protocol/voices.json`, which the widget also reads. */
export interface VoiceOptions {
  /** Used when the visitor has not chosen a voice. */
  readonly defaultVoice: string;
  readonly voices: readonly string[];
  /** Primary language subtags of the voices' locales, such as `en`. */
  readonly languages: readonly string[];
}

interface VoiceFile {
  readonly defaultVoice?: unknown;
  readonly languages?: readonly {
    readonly locales?: readonly unknown[];
    readonly voices?: readonly { readonly id?: unknown }[];
  }[];
}

/** Reads and checks the voice list, so a broken file fails synthesis instead of a deploy. */
export function loadVoices(
  file: URL = new URL('../../protocol/voices.json', import.meta.url),
): VoiceOptions {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as VoiceFile;
  const ids = (parsed.languages ?? []).flatMap((language) =>
    (language.voices ?? []).map((voice) => voice.id),
  );
  if (ids.length === 0 || !ids.every((id): id is string => typeof id === 'string' && id !== '')) {
    throw new Error('protocol/voices.json must list voices, each with an id.');
  }
  const voices = [...new Set(ids)];
  const { defaultVoice } = parsed;
  if (typeof defaultVoice !== 'string' || !voices.includes(defaultVoice)) {
    throw new Error('protocol/voices.json must name one of its voices as defaultVoice.');
  }
  const locales = (parsed.languages ?? []).flatMap((language) => language.locales ?? []);
  if (!locales.every((locale): locale is string => typeof locale === 'string' && locale !== '')) {
    throw new Error('protocol/voices.json must give each language its locales.');
  }
  const languages = [...new Set(locales.map((locale) => locale.split('-')[0] ?? locale))];
  return { defaultVoice, voices, languages };
}

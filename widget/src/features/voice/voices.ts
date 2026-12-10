import voiceList from '../../../../protocol/voices.json';

/** A voice the agent can speak with, from `protocol/voices.json`. */
export interface Voice {
  readonly id: string;
  readonly name: string;
  readonly style: 'feminine' | 'masculine';
  /** Speaks every supported language, not only its group's. */
  readonly polyglot?: boolean;
}

export interface VoiceGroup {
  readonly name: string;
  readonly locales: readonly string[];
  readonly voices: readonly Voice[];
}

export const voiceGroups = voiceList.languages as readonly VoiceGroup[];
export const defaultVoice: string = voiceList.defaultVoice;

const offered = new Set(voiceGroups.flatMap((group) => group.voices.map((voice) => voice.id)));

export function isOfferedVoice(id: unknown): id is string {
  return typeof id === 'string' && offered.has(id);
}

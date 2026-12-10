import { describe, expect, it } from 'vitest';
import { unfilteredLanguages } from '../lib/constructs/voice-agent-runtime.ts';
import { loadVoices } from '../lib/voices.ts';

const fixture = (name: string) => new URL(`fixtures/voices/${name}.json`, import.meta.url);

describe('loadVoices', () => {
  it('reads each voice in the shared list once, with a default from it', () => {
    const { defaultVoice, voices } = loadVoices();

    expect(voices).toContain(defaultVoice);
    expect(voices).toContain('lupe');
    expect(new Set(voices).size).toBe(voices.length);
  });

  it('offers only languages the guardrail filters', () => {
    expect(unfilteredLanguages(loadVoices().languages)).toEqual([]);
  });

  it('names an offered language the guardrail would not filter', () => {
    expect(unfilteredLanguages(['en', 'de', 'es', 'hi'])).toEqual(['de', 'hi']);
  });

  it('rejects a default that is not one of the voices', () => {
    expect(() => loadVoices(fixture('unknown-default'))).toThrow(/defaultVoice/);
  });

  it('rejects a voice without an id', () => {
    expect(() => loadVoices(fixture('missing-id'))).toThrow(/each with an id/);
  });
});

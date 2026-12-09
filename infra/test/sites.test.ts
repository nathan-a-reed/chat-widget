import { describe, expect, it } from 'vitest';
import type { EnvironmentName } from '../lib/config.ts';
import { siteKeyPrefixes, sites } from '../lib/sites.ts';

describe.each(Object.keys(sites) as EnvironmentName[])('%s sites', (environment) => {
  const entries = sites[environment];

  it('name each key after its environment and site', () => {
    for (const site of entries) {
      expect(site.siteKey).toBe(`${siteKeyPrefixes[environment]}${site.name}`);
    }
  });

  it('use each key once', () => {
    const keys = entries.map((site) => site.siteKey);

    expect(new Set(keys).size).toBe(keys.length);
  });

  it('allow only bare https origins', () => {
    for (const origin of entries.flatMap((site) => site.allowedOrigins)) {
      expect(new URL(origin).origin).toBe(origin);
      expect(origin).toMatch(/^https:\/\//);
    }
  });
});

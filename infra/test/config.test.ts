import { describe, expect, it } from 'vitest';
import { loadConfig, stackName } from '../lib/config.ts';

describe('loadConfig', () => {
  it('includes only environments with an account ID', () => {
    expect(loadConfig({ TEST_ACCOUNT_ID: '444455556666' }).accounts).toEqual({
      test: '444455556666',
    });
  });

  it('rejects an account ID that is not 12 digits', () => {
    expect(() => loadConfig({ PROD_ACCOUNT_ID: '1234' })).toThrow(/12-digit/);
  });
});

describe('stackName', () => {
  it('follows the <Project>-<Stage>-<Purpose> form', () => {
    expect(stackName('prod', 'Data')).toBe('ChatWidget-Prod-Data');
  });
});

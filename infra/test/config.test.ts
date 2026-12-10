import { describe, expect, it } from 'vitest';
import { loadConfig, stackName } from '../lib/config.ts';

describe('loadConfig', () => {
  it('includes only environments with an account ID', () => {
    expect(loadConfig({ TEST_ACCOUNT_ID: '444455556666' }).accounts).toEqual({
      test: '444455556666',
    });
  });

  it('reads the widget build from widget/dist unless WIDGET_DIRECTORY is set', () => {
    expect(loadConfig({}).widgetDirectory).toMatch(/\/widget\/dist$/);
    expect(loadConfig({ WIDGET_DIRECTORY: '/tmp/widget' }).widgetDirectory).toBe('/tmp/widget');
  });

  it('rejects an alarm address that is not an email address', () => {
    expect(() => loadConfig({ ALARM_EMAIL: 'alarms' })).toThrow(/email address/);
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

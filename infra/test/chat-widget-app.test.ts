import { describe, expect, it } from 'vitest';
import { addChatWidget } from '../lib/chat-widget-app.ts';
import { loadConfig } from '../lib/config.ts';
import { createTestApp, exampleVariables } from './fixtures.ts';

describe('addChatWidget', () => {
  it('adds no stage for an environment without an account ID', () => {
    const stages = addChatWidget(
      createTestApp(),
      loadConfig({
        TEST_ACCOUNT_ID: exampleVariables.TEST_ACCOUNT_ID,
        ALARM_EMAIL: exampleVariables.ALARM_EMAIL,
        WIDGET_DIRECTORY: exampleVariables.WIDGET_DIRECTORY,
      }),
    );
    expect(Object.keys(stages)).toEqual(['test']);
  });

  it('refuses to synthesize an environment without an alarm address', () => {
    const variables = { ...exampleVariables, ALARM_EMAIL: '' };
    expect(() => addChatWidget(createTestApp(), loadConfig(variables))).toThrow(/ALARM_EMAIL/);
  });

  it('protects the prod data stack from deletion and leaves test unprotected', () => {
    const stages = addChatWidget(createTestApp(), loadConfig(exampleVariables));
    expect(stages.prod?.data.terminationProtection).toBe(true);
    expect(stages.test?.data.terminationProtection).toBe(false);
  });

  it('tags every stack for cost allocation', () => {
    const stages = addChatWidget(createTestApp(), loadConfig(exampleVariables));
    for (const stack of [stages.test?.data, stages.test?.app]) {
      expect(stack?.tags.tagValues()).toEqual({
        Project: 'chat-widget',
        Environment: 'test',
        Repository: 'nathan-a-reed/chat-widget',
      });
    }
  });
});

describe('cdk-nag', () => {
  // `cdk synth` without a stack selector skips validation of stacks inside stages,
  // so this test is what catches findings before a deploy does.
  it('reports no unacknowledged findings in any stage', () => {
    const app = createTestApp();
    addChatWidget(app, loadConfig(exampleVariables));
    expect(() => app.synth()).not.toThrow();
  });
});

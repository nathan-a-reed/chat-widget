import { readFileSync } from 'node:fs';
import { App, type AppProps } from 'aws-cdk-lib';

export const exampleAccounts = {
  test: '444455556666',
  prod: '777788889999',
};

/** Every variable the app reads, with example values and a small fixture in place of the widget build. */
export const exampleVariables = {
  TEST_ACCOUNT_ID: exampleAccounts.test,
  PROD_ACCOUNT_ID: exampleAccounts.prod,
  ALARM_EMAIL: 'alarms@example.com',
  WIDGET_DIRECTORY: new URL('./fixtures/widget', import.meta.url).pathname,
};

const cdkJson = JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8')) as {
  context: Record<string, unknown>;
};

/**
 * App configured like `cdk synth`, with the feature flags from `cdk.json`. Asset bundling is
 * skipped, so tests need neither uv nor Docker; `npm run synth` bundles.
 */
export function createTestApp(props: AppProps = {}): App {
  return new App({
    analyticsReporting: true,
    ...props,
    context: { ...cdkJson.context, 'aws:cdk:bundling-stacks': [], ...props.context },
  });
}

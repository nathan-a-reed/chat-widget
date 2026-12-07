import { readFileSync } from 'node:fs';
import { App, type AppProps } from 'aws-cdk-lib';

export const exampleAccounts = {
  test: '444455556666',
  prod: '777788889999',
};

/** Every variable the app reads, with example values. */
export const exampleVariables = {
  TEST_ACCOUNT_ID: exampleAccounts.test,
  PROD_ACCOUNT_ID: exampleAccounts.prod,
};

const cdkJson = JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8')) as {
  context: Record<string, unknown>;
};

/** App configured like `cdk synth`, with the feature flags from `cdk.json`. */
export function createTestApp(props: AppProps = {}): App {
  return new App({
    analyticsReporting: true,
    ...props,
    context: { ...cdkJson.context, ...props.context },
  });
}

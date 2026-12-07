export type EnvironmentName = 'test' | 'prod';

/** Settings that differ between environments. */
export interface EnvironmentConfig {
  /** Keep stateful resources, and protect their stack, if the stack is deleted. */
  readonly retainData: boolean;
}

export interface ChatWidgetConfig {
  /** Value of the `Project` tag. */
  readonly project: string;
  /** Value of the `Repository` tag. */
  readonly repository: string;
  readonly region: string;
  /**
   * Account IDs for the environments to synthesize. An environment without an
   * account ID is left out of the app, so a deployment can never target an
   * account it was not given.
   */
  readonly accounts: Readonly<Partial<Record<EnvironmentName, string>>>;
  readonly environments: Readonly<Record<EnvironmentName, EnvironmentConfig>>;
}

export const accountIdVariables: Readonly<Record<EnvironmentName, string>> = {
  test: 'TEST_ACCOUNT_ID',
  prod: 'PROD_ACCOUNT_ID',
};

const environmentNames = Object.keys(accountIdVariables) as EnvironmentName[];

const stageNames: Readonly<Record<EnvironmentName, string>> = {
  test: 'Test',
  prod: 'Prod',
};

type Variables = Readonly<Record<string, string | undefined>>;

function readAccountId(variables: Variables, name: string): string | undefined {
  const value = variables[name]?.trim();
  if (!value) {
    return undefined;
  }
  if (!/^\d{12}$/.test(value)) {
    throw new Error(`${name} must be a 12-digit AWS account ID.`);
  }
  return value;
}

/**
 * Reads account IDs from environment variables, which keep them out of source;
 * CI provides them from GitHub environment variables.
 */
export function loadConfig(variables: Variables): ChatWidgetConfig {
  const accounts: Partial<Record<EnvironmentName, string>> = {};
  for (const name of environmentNames) {
    const accountId = readAccountId(variables, accountIdVariables[name]);
    if (accountId) {
      accounts[name] = accountId;
    }
  }

  return {
    project: 'chat-widget',
    repository: 'nathan-a-reed/chat-widget',
    region: 'us-east-1',
    accounts,
    environments: {
      test: { retainData: false },
      prod: { retainData: true },
    },
  };
}

/** Construct ID of the environment's stage, which is also its stack name segment. */
export function stageName(environment: EnvironmentName): string {
  return stageNames[environment];
}

/** Stack name in the `<Project>-<Stage>-<Purpose>` form, for example `ChatWidget-Test-Data`. */
export function stackName(environment: EnvironmentName, purpose: string): string {
  return `ChatWidget-${stageName(environment)}-${purpose}`;
}

/**
 * Tags for every stack. CloudFormation propagates stack tags to the stack's
 * resources, which makes them usable as cost allocation tags.
 */
export function stackTags(
  config: ChatWidgetConfig,
  environment: EnvironmentName,
): Record<string, string> {
  return {
    Project: config.project,
    Environment: environment,
    Repository: config.repository,
  };
}

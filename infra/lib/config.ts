import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { loadVoices, type VoiceOptions } from './voices.ts';

export type EnvironmentName = 'test' | 'prod';

/** Settings that differ between environments. */
export interface EnvironmentConfig {
  /** Keep stateful resources, and protect their stack, if the stack is deleted. */
  readonly retainData: boolean;
  /** Ledger spend allowed across all sites in a calendar month, in USD. */
  readonly globalMonthlyCapUsd: number;
  /** Origin the widget is served from; the frame calls the Session API from it. */
  readonly widgetOrigin: string;
  readonly logRetention: RetentionDays;
  /** Send `X-Robots-Tag: noindex` on every response. */
  readonly noindex: boolean;
}

/** Limits on `POST /api/session` across all callers, before any check or charge. */
export interface SessionApiConfig {
  /** Steady requests per second. */
  readonly rateLimit: number;
  /** Requests allowed at once above the steady rate. */
  readonly burstLimit: number;
}

/** USD per million tokens of each kind that Nova Sonic reports. */
export interface TokenPrices {
  readonly inputSpeech: number;
  readonly outputSpeech: number;
  readonly inputText: number;
  readonly outputText: number;
}

/** Settings for the voice agent on AgentCore Runtime, the same in every environment. */
export interface AgentConfig {
  readonly modelId: string;
  /**
   * Cost of a conversation minute, used until the model reports token usage and
   * as the size of each ledger charge.
   */
  readonly usdPerMinute: number;
  readonly tokenPrices: TokenPrices;
  readonly maxConversationSeconds: number;
  readonly idleSeconds: number;
  /** Voices a visitor may choose, and the one used otherwise. */
  readonly voices: VoiceOptions;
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
  readonly agent: AgentConfig;
  readonly sessionApi: SessionApiConfig;
  /**
   * Address that receives the environment's alarms, from `ALARM_EMAIL` rather than source.
   * Every stage requires it.
   */
  readonly alarmEmail?: string;
  /** Foundation SSM parameter that holds the ID of the account's hosted zone. */
  readonly zoneIdParameter: string;
  /** The widget build (`widget/dist`) that hosting uploads. */
  readonly widgetDirectory: string;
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
 * CI provides them, and `ALARM_EMAIL`, from GitHub environment variables. `WIDGET_DIRECTORY` overrides
 * where the widget build is read from.
 */
export function loadConfig(variables: Variables): ChatWidgetConfig {
  const accounts: Partial<Record<EnvironmentName, string>> = {};
  for (const name of environmentNames) {
    const accountId = readAccountId(variables, accountIdVariables[name]);
    if (accountId) {
      accounts[name] = accountId;
    }
  }

  const alarmEmail = variables.ALARM_EMAIL?.trim();
  if (alarmEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alarmEmail)) {
    throw new Error('ALARM_EMAIL must be an email address.');
  }

  let widgetDirectory = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../widget/dist');
  const configuredWidgetDirectory = variables.WIDGET_DIRECTORY?.trim();
  if (configuredWidgetDirectory) {
    widgetDirectory = configuredWidgetDirectory;
  }

  return {
    project: 'chat-widget',
    repository: 'nathan-a-reed/chat-widget',
    region: 'us-east-1',
    accounts,
    environments: {
      test: {
        retainData: false,
        globalMonthlyCapUsd: 3,
        widgetOrigin: 'https://chat.test.nathanreed.dev',
        logRetention: RetentionDays.ONE_MONTH,
        noindex: true,
      },
      prod: {
        retainData: true,
        globalMonthlyCapUsd: 25,
        widgetOrigin: 'https://chat.nathanreed.dev',
        logRetention: RetentionDays.THREE_MONTHS,
        noindex: false,
      },
    },
    agent: {
      modelId: 'amazon.nova-2-5-sonic',
      // TODO(CHAT-18): replace with measured cost per minute and prices from the Bedrock pricing page.
      // Placeholders: the design's upper planning estimate per minute, and its third-party speech
      // prices, with text charged at the speech rates so the ledger overcounts rather than undercounts.
      usdPerMinute: 0.05,
      tokenPrices: { inputSpeech: 3, outputSpeech: 12, inputText: 3, outputText: 12 },
      maxConversationSeconds: 600,
      idleSeconds: 60,
      voices: loadVoices(),
    },
    // A visitor starts one session per conversation, so a handful a second is generous; the
    // ledger's caps bound cost, and this bounds how fast a script can try.
    sessionApi: { rateLimit: 5, burstLimit: 10 },
    zoneIdParameter: '/foundation/dns/zone-id',
    widgetDirectory,
    ...(alarmEmail ? { alarmEmail } : {}),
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

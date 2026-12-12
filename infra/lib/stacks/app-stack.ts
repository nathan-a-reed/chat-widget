import { fileURLToPath } from 'node:url';
import { RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import type { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import type { AgentConfig, EnvironmentConfig, SessionApiConfig } from '../config.ts';
import { AlarmTopic } from '../constructs/alarm-topic.ts';
import { SessionApi } from '../constructs/session-api.ts';
import { VoiceAgentRuntime } from '../constructs/voice-agent-runtime.ts';
import { WidgetHosting } from '../constructs/widget-hosting.ts';
import type { SiteConfig } from '../sites.ts';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const functionsDirectory = fileURLToPath(new URL('../../../functions/', import.meta.url));
const ledgerPackage = {
  directory: fileURLToPath(new URL('../../../ledger/', import.meta.url)),
  packageName: 'usage_ledger',
};

export interface AppStackProps extends StackProps {
  readonly environmentConfig: EnvironmentConfig;
  readonly agent: AgentConfig;
  readonly sessionApi: SessionApiConfig;
  readonly sites: readonly SiteConfig[];
  readonly ledgerTable: ITable;
  readonly alarmEmail: string;
  readonly zoneIdParameter: string;
  readonly widgetDirectory: string;
}

/**
 * Stateless resources: widget hosting, the Session API, the AgentCore runtime,
 * the dashboard and alarms, and the kill switch.
 */
export class AppStack extends Stack {
  /** Set to `on` to pause every conversation and refuse new ones. */
  public readonly killSwitch: StringParameter;
  public readonly voiceAgent: VoiceAgentRuntime;
  public readonly sessionApi: SessionApi;
  public readonly hosting: WidgetHosting;
  /** Destination for every alarm and budget notification. */
  public readonly alarms: AlarmTopic;

  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, props);

    this.killSwitch = new StringParameter(this, 'KillSwitch', {
      description: 'Set to "on" to pause the chat widget for everyone; "off" otherwise',
      stringValue: 'off',
    });

    this.alarms = new AlarmTopic(this, 'Alarms', { email: props.alarmEmail });

    this.voiceAgent = new VoiceAgentRuntime(this, 'VoiceAgent', {
      repositoryRoot,
      agent: props.agent,
      ledgerTable: props.ledgerTable,
      globalMonthlyCapUsd: props.environmentConfig.globalMonthlyCapUsd,
      killSwitch: this.killSwitch,
    });

    const { environmentConfig } = props;
    this.sessionApi = new SessionApi(this, 'SessionApi', {
      functionsDirectory,
      localPackages: [ledgerPackage],
      limits: props.sessionApi,
      sites: props.sites,
      voices: props.agent.voices.voices,
      widgetOrigin: environmentConfig.widgetOrigin,
      ledgerTable: props.ledgerTable,
      globalMonthlyCapUsd: environmentConfig.globalMonthlyCapUsd,
      chunkUsd: props.agent.usdPerMinute,
      killSwitch: this.killSwitch,
      agentRuntimeArn: this.voiceAgent.runtime.attrAgentRuntimeArn,
      logRetention: environmentConfig.logRetention,
      // Logs are kept with the data in prod, so a replaced stack does not lose them.
      removalPolicy: environmentConfig.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });

    this.hosting = new WidgetHosting(this, 'Hosting', {
      widgetDirectory: props.widgetDirectory,
      widgetOrigin: environmentConfig.widgetOrigin,
      zoneIdParameter: props.zoneIdParameter,
      sites: props.sites,
      sessionApi: this.sessionApi.api,
      noindex: environmentConfig.noindex,
    });
  }
}

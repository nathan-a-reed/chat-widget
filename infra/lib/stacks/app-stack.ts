import { fileURLToPath } from 'node:url';
import { Stack, type StackProps } from 'aws-cdk-lib';
import type { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import type { AgentConfig, EnvironmentConfig } from '../config.ts';
import { VoiceAgentRuntime } from '../constructs/voice-agent-runtime.ts';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

export interface AppStackProps extends StackProps {
  readonly environmentConfig: EnvironmentConfig;
  readonly agent: AgentConfig;
  readonly ledgerTable: ITable;
}

/**
 * Stateless resources: widget hosting, the Session API, the AgentCore runtime,
 * the dashboard and alarms, and the kill switch.
 */
export class AppStack extends Stack {
  /** Set to `on` to pause every conversation and refuse new ones. */
  public readonly killSwitch: StringParameter;
  public readonly voiceAgent: VoiceAgentRuntime;

  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, props);

    this.killSwitch = new StringParameter(this, 'KillSwitch', {
      description: 'Set to "on" to pause the chat widget for everyone; "off" otherwise',
      stringValue: 'off',
    });

    this.voiceAgent = new VoiceAgentRuntime(this, 'VoiceAgent', {
      repositoryRoot,
      agent: props.agent,
      ledgerTable: props.ledgerTable,
      globalMonthlyCapUsd: props.environmentConfig.globalMonthlyCapUsd,
      killSwitch: this.killSwitch,
    });
  }
}

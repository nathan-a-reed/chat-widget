import { createHash } from 'node:crypto';
import { Names, Stack, Validations } from 'aws-cdk-lib';
import { CfnGuardrail, CfnGuardrailVersion } from 'aws-cdk-lib/aws-bedrock';
import { CfnRuntime } from 'aws-cdk-lib/aws-bedrockagentcore';
import type { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { DockerImageAsset, Platform } from 'aws-cdk-lib/aws-ecr-assets';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import type { IStringParameter } from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import type { AgentConfig } from '../config.ts';

export interface VoiceAgentRuntimeProps {
  /** Directory that holds `agent/Dockerfile` and `protocol/`: the image's build context. */
  readonly repositoryRoot: string;
  readonly agent: AgentConfig;
  readonly ledgerTable: ITable;
  readonly globalMonthlyCapUsd: number;
  /** Parameter whose value `on` pauses every conversation. */
  readonly killSwitch: IStringParameter;
}

/**
 * Languages the guardrail's Classic tier filters for content and prompt attacks. The Standard
 * tier covers more, but needs cross-Region inference outside us-east-1.
 */
export const filteredLanguages: readonly string[] = ['en', 'fr', 'es'];

/** Languages a visitor could choose that the guardrail would not filter. */
export function unfilteredLanguages(languages: readonly string[]): string[] {
  return languages.filter((language) => !filteredLanguages.includes(language));
}

/**
 * The voice agent container on AgentCore Runtime, its role, and the guardrail it
 * applies to each visitor transcript. The design keeps AgentCore on L1 constructs
 * wrapped here rather than the alpha module.
 */
export class VoiceAgentRuntime extends Construct {
  public readonly runtime: CfnRuntime;
  public readonly role: Role;

  constructor(scope: Construct, id: string, props: VoiceAgentRuntimeProps) {
    super(scope, id);
    const unfiltered = unfilteredLanguages(props.agent.voices.languages);
    if (unfiltered.length > 0) {
      throw new Error(
        `The guardrail does not filter ${unfiltered.join(', ')}; remove those voices from protocol/voices.json.`,
      );
    }
    const { region, account } = Stack.of(this);

    const image = new DockerImageAsset(this, 'Image', {
      directory: props.repositoryRoot,
      file: 'agent/Dockerfile',
      platform: Platform.LINUX_ARM64,
    });

    // Nova Sonic does not filter speech itself, so the agent applies this to each
    // final visitor transcript and ends the conversation when it intervenes.
    const contentFilters = {
      filtersConfig: [
        ...['HATE', 'INSULTS', 'SEXUAL', 'VIOLENCE', 'MISCONDUCT'].map((type) => ({
          type,
          inputStrength: 'MEDIUM',
          outputStrength: 'MEDIUM',
        })),
        { type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE' },
      ],
    };
    const blockedMessage = 'The conversation was ended because of its content.';
    const guardrail = new CfnGuardrail(this, 'Guardrail', {
      name: Names.uniqueResourceName(this, { maxLength: 50, separator: '-' }),
      description: 'Checks what visitors say to the voice agent',
      blockedInputMessaging: blockedMessage,
      blockedOutputsMessaging: blockedMessage,
      contentPolicyConfig: contentFilters,
    });
    // A guardrail version is immutable, so the filters' hash in its description
    // replaces it, and publishes a new version, whenever the filters change.
    const filtersHash = createHash('sha256')
      .update(JSON.stringify(contentFilters))
      .digest('hex')
      .slice(0, 12);
    const guardrailVersion = new CfnGuardrailVersion(this, 'GuardrailVersion', {
      guardrailIdentifier: guardrail.attrGuardrailId,
      description: `Content filters ${filtersHash}`,
    });

    this.role = new Role(this, 'Role', {
      description: 'Voice agent on AgentCore Runtime',
      assumedBy: new ServicePrincipal('bedrock-agentcore.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': account },
          ArnLike: { 'aws:SourceArn': `arn:aws:bedrock-agentcore:${region}:${account}:*` },
        },
      }),
    });
    image.repository.grantPull(this.role);
    props.ledgerTable.grant(this.role, 'dynamodb:UpdateItem');
    props.killSwitch.grantRead(this.role);

    const runtimeLogGroups = `arn:aws:logs:${region}:${account}:log-group:/aws/bedrock-agentcore/runtimes/*`;
    const runtimeLogStreams = `${runtimeLogGroups}:log-stream:*`;
    const workloadIdentities = `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default/workload-identity/*`;
    for (const statement of [
      new PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [`arn:aws:bedrock:${region}::foundation-model/${props.agent.modelId}`],
      }),
      new PolicyStatement({
        actions: ['bedrock:ApplyGuardrail'],
        resources: [guardrail.attrGuardrailArn],
      }),
      new PolicyStatement({
        actions: ['logs:CreateLogGroup', 'logs:DescribeLogStreams'],
        resources: [runtimeLogGroups],
      }),
      new PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [runtimeLogStreams],
      }),
      new PolicyStatement({
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: { StringEquals: { 'cloudwatch:namespace': 'bedrock-agentcore' } },
      }),
      new PolicyStatement({
        actions: ['bedrock-agentcore:GetWorkloadAccessToken'],
        resources: [
          `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default`,
          workloadIdentities,
        ],
      }),
    ]) {
      this.role.addToPrincipalPolicy(statement);
    }

    const { agent } = props;
    this.runtime = new CfnRuntime(this, 'Runtime', {
      agentRuntimeName: Names.uniqueResourceName(this, { maxLength: 48, separator: '_' }),
      description: 'Voice agent: widget to Nova Sonic over a presigned WebSocket',
      agentRuntimeArtifact: { containerConfiguration: { containerUri: image.imageUri } },
      networkConfiguration: { networkMode: 'PUBLIC' },
      protocolConfiguration: 'HTTP',
      roleArn: this.role.roleArn,
      // The runtime outlives the longest conversation, and closes a session soon after
      // the agent has ended it.
      lifecycleConfiguration: {
        idleRuntimeSessionTimeout: 120,
        maxLifetime: agent.maxConversationSeconds + 300,
      },
      environmentVariables: {
        MODEL_ID: agent.modelId,
        VOICE_ID: agent.voices.defaultVoice,
        VOICES: JSON.stringify(agent.voices.voices),
        MAX_DURATION_SECONDS: String(agent.maxConversationSeconds),
        IDLE_SECONDS: String(agent.idleSeconds),
        LEDGER_TABLE: props.ledgerTable.tableName,
        GLOBAL_MONTHLY_CAP_USD: String(props.globalMonthlyCapUsd),
        USD_PER_MINUTE: String(agent.usdPerMinute),
        TOKEN_PRICES_USD_PER_MILLION: JSON.stringify(agent.tokenPrices),
        KILL_SWITCH_PARAMETER: props.killSwitch.parameterName,
        GUARDRAIL_ID: guardrail.attrGuardrailId,
        GUARDRAIL_VERSION: guardrailVersion.attrVersion,
      },
    });
    // AgentCore checks the role's permissions when it creates the runtime.
    this.runtime.node.addDependency(this.role);

    const defaultPolicy = this.role.node.findChild('DefaultPolicy').node.defaultChild;
    if (!defaultPolicy) {
      throw new Error('The agent role has no default policy.');
    }
    const wildcardReasons: Record<string, string> = {
      '*': 'ecr:GetAuthorizationToken and cloudwatch:PutMetricData have no resource ARN; metrics are limited to the bedrock-agentcore namespace by condition.',
      [runtimeLogGroups]: 'AgentCore names each runtime log group at run time under this prefix.',
      [runtimeLogStreams]: 'AgentCore names each runtime log stream at run time under this prefix.',
      [workloadIdentities]:
        'AgentCore names the runtime workload identity when it creates the runtime.',
    };
    for (const [resource, reason] of Object.entries(wildcardReasons)) {
      Validations.of(defaultPolicy).acknowledge({
        id: `AwsSolutions::AwsSolutions-IAM5[Resource::${resource}]`,
        reason,
      });
    }
  }
}

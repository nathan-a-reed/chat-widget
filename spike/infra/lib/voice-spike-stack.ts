import { CfnOutput, Stack, Validations, type StackProps } from 'aws-cdk-lib';
import { CfnGuardrail } from 'aws-cdk-lib/aws-bedrock';
import { CfnRuntime } from 'aws-cdk-lib/aws-bedrockagentcore';
import { DockerImageAsset, Platform } from 'aws-cdk-lib/aws-ecr-assets';
import { Effect, Policy, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

export interface VoiceSpikeStackProps extends StackProps {
  /** Directory holding the agent's Dockerfile. */
  readonly agentDirectory: string;
  /** Speech-to-speech models the page may choose between. The first is the default. */
  readonly modelIds: readonly string[];
  readonly maxConversationSeconds: number;
}

/**
 * The voice agent on AgentCore Runtime, for the CHAT-6 and CHAT-7 spike only. It is deployed
 * by hand to the test account and destroyed once the measurements are recorded.
 */
export class VoiceSpikeStack extends Stack {
  constructor(scope: Construct, id: string, props: VoiceSpikeStackProps) {
    super(scope, id, props);

    const image = new DockerImageAsset(this, 'AgentImage', {
      directory: props.agentDirectory,
      platform: Platform.LINUX_ARM64,
    });

    // Applied to each final visitor transcript so the spike can measure ApplyGuardrail latency
    // and cost for a speech-to-speech stream, which Nova Sonic does not filter itself.
    const guardrail = new CfnGuardrail(this, 'InputGuardrail', {
      name: `${this.stackName}-input`,
      blockedInputMessaging: 'I can only help with questions about Nathan and his work.',
      blockedOutputsMessaging: 'I can only help with questions about Nathan and his work.',
      contentPolicyConfig: {
        filtersConfig: [
          ...['HATE', 'INSULTS', 'SEXUAL', 'VIOLENCE', 'MISCONDUCT'].map((type) => ({
            type,
            inputStrength: 'HIGH',
            outputStrength: 'HIGH',
          })),
          { type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE' },
        ],
      },
    });

    const role = new Role(this, 'RuntimeRole', {
      description: 'Voice spike agent on AgentCore Runtime',
      assumedBy: new ServicePrincipal('bedrock-agentcore.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: { 'aws:SourceArn': `arn:aws:bedrock-agentcore:${this.region}:${this.account}:*` },
        },
      }),
    });

    const runtimeLogGroups = `arn:aws:logs:${this.region}:${this.account}:log-group:/aws/bedrock-agentcore/runtimes/*`;
    const runtimeLogStreams = `${runtimeLogGroups}:log-stream:*`;
    const workloadIdentities = `arn:aws:bedrock-agentcore:${this.region}:${this.account}:workload-identity-directory/default/workload-identity/*`;
    const policy = new Policy(this, 'RuntimePolicy', {
      roles: [role],
      statements: [
        new PolicyStatement({
          actions: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer'],
          resources: [image.repository.repositoryArn],
        }),
        new PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
        new PolicyStatement({
          actions: ['bedrock:InvokeModel'],
          resources: props.modelIds.map(
            (modelId) => `arn:aws:bedrock:${this.region}::foundation-model/${modelId}`,
          ),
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
          effect: Effect.ALLOW,
          actions: ['bedrock-agentcore:GetWorkloadAccessToken'],
          resources: [
            `arn:aws:bedrock-agentcore:${this.region}:${this.account}:workload-identity-directory/default`,
            workloadIdentities,
          ],
        }),
      ],
    });
    const wildcardReasons: Record<string, string> = {
      '*': 'ecr:GetAuthorizationToken and cloudwatch:PutMetricData have no resource ARN; metrics are limited to the bedrock-agentcore namespace by condition.',
      [runtimeLogGroups]: 'AgentCore names each runtime log group at run time under this prefix.',
      [runtimeLogStreams]: 'AgentCore names each runtime log stream at run time under this prefix.',
      [workloadIdentities]: 'AgentCore names the runtime workload identity when it creates the runtime.',
    };
    for (const [resource, reason] of Object.entries(wildcardReasons)) {
      Validations.of(policy.node.defaultChild!).acknowledge({
        id: `AwsSolutions::AwsSolutions-IAM5[Resource::${resource}]`,
        reason,
      });
    }

    const runtime = new CfnRuntime(this, 'AgentRuntime', {
      agentRuntimeName: 'ChatWidgetVoiceSpike',
      description: 'Voice spike: browser to Nova Sonic over a presigned WebSocket',
      agentRuntimeArtifact: { containerConfiguration: { containerUri: image.imageUri } },
      networkConfiguration: { networkMode: 'PUBLIC' },
      protocolConfiguration: 'HTTP',
      roleArn: role.roleArn,
      lifecycleConfiguration: { idleRuntimeSessionTimeout: 120, maxLifetime: 900 },
      environmentVariables: {
        ALLOWED_MODEL_IDS: props.modelIds.join(','),
        MAX_CONVERSATION_SECONDS: String(props.maxConversationSeconds),
        GUARDRAIL_ID: guardrail.attrGuardrailId,
        GUARDRAIL_VERSION: 'DRAFT',
      },
    });
    // The runtime checks its role's permissions when it is created.
    runtime.node.addDependency(policy);

    new CfnOutput(this, 'RuntimeArn', { value: runtime.attrAgentRuntimeArn });
    new CfnOutput(this, 'GuardrailId', { value: guardrail.attrGuardrailId });
  }
}

import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VoiceSpikeStack } from '../lib/voice-spike-stack.ts';

function template(): Template {
  const app = new App();
  const stack = new VoiceSpikeStack(app, 'VoiceSpike', {
    env: { account: '111122223333', region: 'us-east-1' },
    agentDirectory: fileURLToPath(new URL('../..', import.meta.url)),
    modelIds: ['amazon.nova-2-sonic-v1:0', 'amazon.nova-2-5-sonic'],
    maxConversationSeconds: 300,
  });
  return Template.fromStack(stack);
}

describe('VoiceSpikeStack', () => {
  it('lets only AgentCore in this account assume the runtime role', () => {
    template().hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Principal: { Service: 'bedrock-agentcore.amazonaws.com' },
            Condition: {
              StringEquals: { 'aws:SourceAccount': '111122223333' },
              ArnLike: { 'aws:SourceArn': 'arn:aws:bedrock-agentcore:us-east-1:111122223333:*' },
            },
          }),
        ],
      },
    });
  });

  it('allows invoking only the listed speech models', () => {
    const policies = template().findResources('AWS::IAM::Policy');
    const statements = Object.values(policies).flatMap(
      (policy) => (policy as { Properties: { PolicyDocument: { Statement: unknown[] } } }).Properties.PolicyDocument.Statement,
    ) as { Action: string | string[]; Resource: unknown }[];
    const invoke = statements.filter((s) => s.Action === 'bedrock:InvokeModel');

    expect(invoke).toHaveLength(1);
    expect(invoke[0]?.Resource).toEqual([
      'arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-2-sonic-v1:0',
      'arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-2-5-sonic',
    ]);
  });

  it('runs the agent container on a public AgentCore runtime with a bounded session lifetime', () => {
    template().hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
      NetworkConfiguration: { NetworkMode: 'PUBLIC' },
      LifecycleConfiguration: { IdleRuntimeSessionTimeout: 120, MaxLifetime: 900 },
      EnvironmentVariables: Match.objectLike({ MAX_CONVERSATION_SECONDS: '300' }),
    });
  });
});

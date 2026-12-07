import { App, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { fileURLToPath } from 'node:url';
import { VoiceSpikeStack } from '../lib/voice-spike-stack.ts';

const app = new App();
Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));

// The account comes from the deploying credentials (CDK_DEFAULT_ACCOUNT), never from source.
new VoiceSpikeStack(app, 'VoiceSpike', {
  stackName: 'ChatWidget-Test-VoiceSpike',
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'us-east-1' },
  tags: { Project: 'chat-widget', Environment: 'test', Repository: 'chat-widget' },
  agentDirectory: fileURLToPath(new URL('../..', import.meta.url)),
  modelIds: ['amazon.nova-2-sonic-v1:0', 'amazon.nova-2-5-sonic'],
  maxConversationSeconds: Number(app.node.tryGetContext('maxConversationSeconds') ?? 300),
});

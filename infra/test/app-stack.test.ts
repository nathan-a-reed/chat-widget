import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  appTemplate,
  config,
  rolePolicyStatements,
  statementsWithActionPrefix,
  type Statement,
} from './templates.ts';
import { exampleVariables } from './fixtures.ts';

function agentPolicyStatements(template: Template): Statement[] {
  return rolePolicyStatements(template, 'VoiceAgentRole');
}

function runtimeVariables(template: Template): Record<string, unknown> {
  const runtimes = Object.values(template.findResources('AWS::BedrockAgentCore::Runtime'));
  expect(runtimes).toHaveLength(1);
  return (runtimes[0] as { Properties: { EnvironmentVariables: Record<string, unknown> } })
    .Properties.EnvironmentVariables;
}

describe('AppStack', () => {
  it('lets only AgentCore in this account assume the agent role', () => {
    const template = appTemplate('prod');

    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Principal: { Service: 'bedrock-agentcore.amazonaws.com' },
            Condition: {
              StringEquals: { 'aws:SourceAccount': exampleVariables.PROD_ACCOUNT_ID },
              ArnLike: {
                'aws:SourceArn': `arn:aws:bedrock-agentcore:us-east-1:${exampleVariables.PROD_ACCOUNT_ID}:*`,
              },
            },
          }),
        ],
      },
    });
  });

  it('limits the agent to invoking its model and applying its guardrail', () => {
    const statements = statementsWithActionPrefix(
      agentPolicyStatements(appTemplate('prod')),
      'bedrock:',
    );

    expect(statements).toEqual([
      {
        Action: 'bedrock:InvokeModel',
        Effect: 'Allow',
        Resource: `arn:aws:bedrock:us-east-1::foundation-model/${config.agent.modelId}`,
      },
      {
        Action: 'bedrock:ApplyGuardrail',
        Effect: 'Allow',
        Resource: { 'Fn::GetAtt': [expect.stringMatching(/^VoiceAgentGuardrail/), 'GuardrailArn'] },
      },
    ]);
  });

  it('lets the agent update the ledger and nothing else in DynamoDB', () => {
    const statements = statementsWithActionPrefix(
      agentPolicyStatements(appTemplate('prod')),
      'dynamodb:',
    );

    expect(statements).toHaveLength(1);
    expect(statements[0]?.Action).toBe('dynamodb:UpdateItem');
    expect(JSON.stringify(statements[0]?.Resource)).toMatch(/LedgerTable.*Arn/);
  });

  it('grants the agent no KMS access', () => {
    const statements = agentPolicyStatements(appTemplate('prod'));

    expect(statementsWithActionPrefix(statements, 'kms:')).toEqual([]);
  });

  it('starts with the kill switch off and passes it to the agent', () => {
    const template = appTemplate('prod');
    const parameters = template.findResources('AWS::SSM::Parameter', {
      Properties: { Value: 'off' },
    });
    const [parameterId] = Object.keys(parameters);

    expect(Object.keys(parameters)).toHaveLength(1);
    expect(runtimeVariables(template).KILL_SWITCH_PARAMETER).toEqual({ Ref: parameterId });
  });

  it.each([
    ['test', '3'],
    ['prod', '25'],
  ] as const)('caps %s at its own monthly spend', (environment, cap) => {
    expect(runtimeVariables(appTemplate(environment)).GLOBAL_MONTHLY_CAP_USD).toBe(cap);
  });

  it('gives the agent and the Session API the same voices, with the agent holding the default', () => {
    const template = appTemplate('prod');
    const voices = JSON.stringify(config.agent.voices.voices);

    expect(runtimeVariables(template)).toMatchObject({
      VOICE_ID: config.agent.voices.defaultVoice,
      VOICES: voices,
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'start_session.handler.lambda_handler',
      Environment: { Variables: Match.objectLike({ VOICES: voices }) },
    });
  });

  it('applies a published guardrail version rather than the draft', () => {
    const variables = runtimeVariables(appTemplate('prod'));

    expect(variables.GUARDRAIL_VERSION).toEqual({
      'Fn::GetAtt': [expect.stringMatching(/^VoiceAgentGuardrailVersion/), 'Version'],
    });
  });

  it('keeps each runtime session alive past the longest conversation', () => {
    const runtime = Object.values(
      appTemplate('prod').findResources('AWS::BedrockAgentCore::Runtime'),
    )[0] as { Properties: { LifecycleConfiguration: { MaxLifetime: number } } };

    expect(runtime.Properties.LifecycleConfiguration.MaxLifetime).toBeGreaterThan(
      config.agent.maxConversationSeconds,
    );
  });

  it('sends alarms to the configured address over an encrypted, TLS-only topic', () => {
    const template = appTemplate('prod');

    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: exampleVariables.ALARM_EMAIL,
    });
    template.hasResourceProperties('AWS::SNS::Topic', {
      KmsMasterKeyId: Match.objectLike({
        'Fn::GetAtt': [Match.stringLikeRegexp('^AlarmsKey'), 'Arn'],
      }),
    });
    template.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });

  it('lets CloudWatch in this account use the alarm key, so alarms can publish', () => {
    appTemplate('prod').hasResourceProperties('AWS::KMS::Key', {
      Description: 'Encrypts chat widget alarm notifications',
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Principal: { Service: 'cloudwatch.amazonaws.com' },
            Action: ['kms:Decrypt', 'kms:GenerateDataKey*'],
            Condition: { StringEquals: { 'aws:SourceAccount': exampleVariables.PROD_ACCOUNT_ID } },
          }),
        ]),
      },
    });
  });
});

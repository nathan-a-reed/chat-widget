import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { addChatWidget } from '../lib/chat-widget-app.ts';
import { loadConfig, type EnvironmentName } from '../lib/config.ts';
import { createTestApp, exampleVariables } from './fixtures.ts';

const config = loadConfig(exampleVariables);

function appTemplate(environment: EnvironmentName): Template {
  const stack = addChatWidget(createTestApp(), config)[environment]?.app;
  if (!stack) {
    throw new Error(`No ${environment} stage`);
  }
  return Template.fromStack(stack);
}

interface Statement {
  Action: string | string[];
  Resource: unknown;
}

function agentPolicyStatements(template: Template): Statement[] {
  const policies = Object.values(template.findResources('AWS::IAM::Policy'));
  expect(policies).toHaveLength(1);
  return (policies[0] as { Properties: { PolicyDocument: { Statement: Statement[] } } }).Properties
    .PolicyDocument.Statement;
}

function statementsWithActionPrefix(statements: Statement[], prefix: string): Statement[] {
  return statements.filter((statement) =>
    [statement.Action].flat().some((action) => action.startsWith(prefix)),
  );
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
});

import { Match } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { sites } from '../lib/sites.ts';
import {
  appTemplate,
  config,
  rolePolicyStatements,
  statementsWithActionPrefix,
} from './templates.ts';

const runtimeArn = {
  'Fn::GetAtt': [Match.stringLikeRegexp('^VoiceAgentRuntime'), 'AgentRuntimeArn'],
};

describe('SessionApi', () => {
  it('lets the function connect only to the agent runtime and its default endpoint', () => {
    const statements = statementsWithActionPrefix(
      rolePolicyStatements(appTemplate('prod'), 'SessionApiHandlerServiceRole'),
      'bedrock-agentcore:',
    );

    expect(statements).toHaveLength(1);
    expect(statements[0]?.Action).toBe('bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream');
    expect(statements[0]?.Resource).toEqual([
      { 'Fn::GetAtt': [expect.stringMatching(/^VoiceAgentRuntime/), 'AgentRuntimeArn'] },
      {
        'Fn::Join': [
          '',
          [
            { 'Fn::GetAtt': [expect.stringMatching(/^VoiceAgentRuntime/), 'AgentRuntimeArn'] },
            '/runtime-endpoint/DEFAULT',
          ],
        ],
      },
    ]);
  });

  it('lets the function write ledger items and nothing else in DynamoDB', () => {
    const statements = statementsWithActionPrefix(
      rolePolicyStatements(appTemplate('prod'), 'SessionApiHandlerServiceRole'),
      'dynamodb:',
    );

    expect(statements).toHaveLength(1);
    expect(statements[0]?.Action).toEqual(['dynamodb:PutItem', 'dynamodb:UpdateItem']);
    expect(JSON.stringify(statements[0]?.Resource)).toMatch(/LedgerTable.*Arn/);
  });

  it('grants the function no KMS access', () => {
    const statements = rolePolicyStatements(appTemplate('prod'), 'SessionApiHandlerServiceRole');

    expect(statementsWithActionPrefix(statements, 'kms:')).toEqual([]);
  });

  it.each(['test', 'prod'] as const)(
    'configures the %s function with its sites, widget origin and cap',
    (environment) => {
      appTemplate(environment).hasResourceProperties('AWS::Lambda::Function', {
        Handler: 'start_session.handler.lambda_handler',
        Environment: {
          Variables: Match.objectLike({
            SITES: JSON.stringify(sites[environment]),
            WIDGET_ORIGIN: config.environments[environment].widgetOrigin,
            GLOBAL_MONTHLY_CAP_USD: String(config.environments[environment].globalMonthlyCapUsd),
            CHUNK_USD: String(config.agent.usdPerMinute),
            AGENT_RUNTIME_ARN: runtimeArn,
          }),
        },
      });
    },
  );

  it('throttles the stage', () => {
    appTemplate('prod').hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: {
        ThrottlingRateLimit: config.sessionApi.rateLimit,
        ThrottlingBurstLimit: config.sessionApi.burstLimit,
      },
    });
  });

  it('serves only POST /api/session', () => {
    const routes = Object.values(appTemplate('prod').findResources('AWS::ApiGatewayV2::Route'));

    expect(
      routes.map((route) => (route as { Properties: { RouteKey: string } }).Properties.RouteKey),
    ).toEqual(['POST /api/session']);
  });

  it('keeps source addresses out of the access logs', () => {
    const stages = Object.values(appTemplate('prod').findResources('AWS::ApiGatewayV2::Stage'));
    const format = (stages[0] as { Properties: { AccessLogSettings: { Format: string } } })
      .Properties.AccessLogSettings.Format;

    expect(format).not.toMatch(/sourceIp|userAgent/);
  });
});

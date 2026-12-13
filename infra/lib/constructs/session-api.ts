import { CfnOutput, Duration, Validations, type RemovalPolicy } from 'aws-cdk-lib';
import { AccessLogFormat } from 'aws-cdk-lib/aws-apigateway';
import {
  HttpApi,
  HttpMethod,
  LogGroupLogDestination,
  type HttpStage,
} from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import type { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, Function, Runtime } from 'aws-cdk-lib/aws-lambda';
import { LogGroup, type RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { IStringParameter } from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import type { SessionApiConfig } from '../config.ts';
import type { SiteConfig } from '../sites.ts';
import { pythonFunctionCode, type LocalPackage } from './python-function-code.ts';

/** The endpoint AgentCore creates with every runtime, which the signed URLs name. */
const runtimeEndpoint = 'DEFAULT';

export interface SessionApiProps {
  /** The `functions/` uv project. */
  readonly functionsDirectory: string;
  /** The uv projects that `functions/` depends on by path, bundled with the handler. */
  readonly localPackages: readonly LocalPackage[];
  readonly limits: SessionApiConfig;
  readonly sites: readonly SiteConfig[];
  /** Voice IDs a visitor may choose. */
  readonly voices: readonly string[];
  readonly widgetOrigin: string;
  readonly ledgerTable: ITable;
  readonly globalMonthlyCapUsd: number;
  /** The first charge for a session, the same size as the agent's later charges. */
  readonly chunkUsd: number;
  readonly killSwitch: IStringParameter;
  /** The AgentCore runtime the signed URLs connect to. */
  readonly agentRuntimeArn: string;
  readonly logRetention: RetentionDays;
  readonly removalPolicy: RemovalPolicy;
}

/**
 * `POST /api/session` on an HTTP API: a Lambda function that checks the site and the kill
 * switch, charges the ledger, and returns a WebSocket URL for the agent runtime.
 */
export class SessionApi extends Construct {
  public readonly api: HttpApi;
  public readonly stage: HttpStage;
  public readonly handler: Function;

  constructor(scope: Construct, id: string, props: SessionApiProps) {
    super(scope, id);

    this.handler = new Function(this, 'Handler', {
      description: 'Session API: starts voice conversations',
      runtime: Runtime.PYTHON_3_13,
      architecture: Architecture.ARM_64,
      code: pythonFunctionCode(props.functionsDirectory, 'start_session', props.localPackages),
      handler: 'start_session.handler.lambda_handler',
      memorySize: 256,
      timeout: Duration.seconds(10),
      logGroup: new LogGroup(this, 'HandlerLogs', {
        retention: props.logRetention,
        removalPolicy: props.removalPolicy,
      }),
      environment: {
        POWERTOOLS_SERVICE_NAME: 'session-api',
        LEDGER_TABLE: props.ledgerTable.tableName,
        GLOBAL_MONTHLY_CAP_USD: String(props.globalMonthlyCapUsd),
        CHUNK_USD: String(props.chunkUsd),
        KILL_SWITCH_PARAMETER: props.killSwitch.parameterName,
        AGENT_RUNTIME_ARN: props.agentRuntimeArn,
        WIDGET_ORIGIN: props.widgetOrigin,
        SITES: JSON.stringify(props.sites),
        VOICES: JSON.stringify(props.voices),
      },
    });
    // The transaction updates the global counter and puts the session record.
    props.ledgerTable.grant(this.handler, 'dynamodb:UpdateItem', 'dynamodb:PutItem');
    props.killSwitch.grantRead(this.handler);
    // Signing a URL needs no permission; connecting with it needs this one, checked against
    // the role that signed it.
    this.handler.addToRolePolicy(
      new PolicyStatement({
        actions: ['bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream'],
        resources: [
          props.agentRuntimeArn,
          `${props.agentRuntimeArn}/runtime-endpoint/${runtimeEndpoint}`,
        ],
      }),
    );

    this.api = new HttpApi(this, 'Api', {
      description: 'Chat widget Session API',
      createDefaultStage: false,
    });
    this.api.addRoutes({
      path: '/api/session',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('StartSession', this.handler),
    });
    const accessLogs = new LogGroup(this, 'AccessLogs', {
      retention: props.logRetention,
      removalPolicy: props.removalPolicy,
    });
    this.stage = this.api.addStage('Stage', {
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: props.limits.rateLimit, burstLimit: props.limits.burstLimit },
      accessLogSettings: {
        destination: new LogGroupLogDestination(accessLogs),
        // No source IP or user agent: the design keeps raw addresses out of storage.
        format: AccessLogFormat.custom(
          JSON.stringify({
            requestId: '$context.requestId',
            requestTime: '$context.requestTime',
            routeKey: '$context.routeKey',
            status: '$context.status',
            responseLatency: '$context.responseLatency',
            integrationError: '$context.integrationErrorMessage',
          }),
        ),
      },
    });

    new CfnOutput(this, 'Url', {
      description: 'Session API endpoint, until CloudFront serves it at /api/*',
      value: this.stage.url,
    });

    const route = this.api.node.findAll().find((child) => child.node.id === 'POST--api--session');
    if (route?.node.defaultChild) {
      Validations.of(route.node.defaultChild).acknowledge({
        id: 'AwsSolutions::AwsSolutions-APIG4',
        reason:
          'Anonymous visitors start sessions; the handler checks the site and origin, the stage is throttled, and the ledger caps spend.',
      });
    }
    Validations.of(this.handler).acknowledge({
      id: 'AwsSolutions::AwsSolutions-L1',
      reason:
        'The functions project pins Python 3.13; moving runtimes is a dependency upgrade of its own.',
    });
    const role = this.handler.role?.node.defaultChild;
    if (role) {
      Validations.of(role).acknowledge({
        id: 'AwsSolutions::AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole]',
        reason: 'Grants only log writes, to the function log group.',
      });
    }
  }
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CfnOutput, Duration, RemovalPolicy, Stack, Validations } from 'aws-cdk-lib';
import type { IHttpApi } from 'aws-cdk-lib/aws-apigatewayv2';
import { Certificate, CertificateValidation } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  Function as CloudFrontFunction,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  PriceClass,
  ResponseHeadersPolicy,
  SecurityPolicyProtocol,
  ViewerProtocolPolicy,
  type BehaviorOptions,
  type ResponseSecurityHeadersBehavior,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { AaaaRecord, ARecord, HostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  ObjectOwnership,
  type CfnBucket,
} from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, CacheControl, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import type { SiteConfig } from '../sites.ts';

/**
 * Path prefix of the widget's files. The widget's Vite config builds the frame for the same
 * prefix (`base`), and host pages load `/v1/loader.js`.
 */
export const widgetPathPrefix = 'v1';

/** Policy for every response except the frame: nothing may frame or be loaded from it. */
export const defaultContentSecurityPolicy = [
  "default-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** The frame's policy without `frame-ancestors`, which the frame response function adds. */
export function framePolicy(region: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    // The Session API is on this origin; conversations go straight to AgentCore Runtime.
    `connect-src 'self' wss://bedrock-agentcore.${region}.amazonaws.com`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/** Site key to its allowed origins, separated by spaces, as the frame response function reads it. */
export function frameAncestorsBySiteKey(sites: readonly SiteConfig[]): Record<string, string> {
  return Object.fromEntries(sites.map((site) => [site.siteKey, site.allowedOrigins.join(' ')]));
}

const otherFeatures = 'camera=(), geolocation=(), payment=(), usb=()';

export interface WidgetHostingProps {
  /** The widget build: `loader.js`, `frame.html` and `assets/`. */
  readonly widgetDirectory: string;
  /** `https://` origin the widget is served from; its host is in the account's zone. */
  readonly widgetOrigin: string;
  /** Foundation SSM parameter that holds the ID of the account's hosted zone. */
  readonly zoneIdParameter: string;
  readonly sites: readonly SiteConfig[];
  /** Served at `/api/*` on the widget's origin. */
  readonly sessionApi: IHttpApi;
  readonly noindex: boolean;
}

/**
 * The widget's origin: a private bucket with the widget build behind CloudFront, which also
 * routes `/api/*` to the Session API, and its certificate and DNS records.
 */
export class WidgetHosting extends Construct {
  public readonly bucket: Bucket;
  public readonly distribution: Distribution;

  constructor(scope: Construct, id: string, props: WidgetHostingProps) {
    super(scope, id);
    const { region, urlSuffix } = Stack.of(this);
    const domainName = new URL(props.widgetOrigin).hostname;

    // The account's zone, owned by aws-foundation. Records are named absolutely, so the zone's
    // name is not needed; a host outside the zone fails the deploy.
    const zone = HostedZone.fromHostedZoneId(
      this,
      'Zone',
      StringParameter.valueForStringParameter(this, props.zoneIdParameter),
    );
    const certificate = new Certificate(this, 'Certificate', {
      domainName,
      validation: CertificateValidation.fromDns(zone),
    });

    // The bucket holds only the build, which every deploy uploads again.
    this.bucket = new Bucket(this, 'WidgetBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const securityHeaders: ResponseSecurityHeadersBehavior = {
      strictTransportSecurity: {
        accessControlMaxAge: Duration.days(730),
        includeSubdomains: true,
        preload: true,
        override: true,
      },
      contentTypeOptions: { override: true },
      referrerPolicy: {
        referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
        override: true,
      },
    };
    const robots = props.noindex
      ? [{ header: 'X-Robots-Tag', value: 'noindex', override: true }]
      : [];

    const defaultHeaders = new ResponseHeadersPolicy(this, 'DefaultHeaders', {
      comment: 'Security headers for the chat widget, except the frame',
      securityHeadersBehavior: {
        ...securityHeaders,
        contentSecurityPolicy: {
          contentSecurityPolicy: defaultContentSecurityPolicy,
          override: true,
        },
        frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          {
            header: 'Permissions-Policy',
            value: `${otherFeatures}, microphone=()`,
            override: true,
          },
          ...robots,
        ],
      },
    });

    // No X-Frame-Options, which cannot allow other origins; the response function sets the CSP.
    const frameHeaders = new ResponseHeadersPolicy(this, 'FrameHeaders', {
      comment: 'Security headers for the chat widget frame',
      securityHeadersBehavior: securityHeaders,
      customHeadersBehavior: {
        customHeaders: [
          {
            header: 'Permissions-Policy',
            value: `${otherFeatures}, microphone=(self)`,
            override: true,
          },
          ...robots,
        ],
      },
    });

    const frameResponseSource = readFileSync(
      new URL('../functions/frame-response.js', import.meta.url),
      'utf8',
    );
    const frameResponse = new CloudFrontFunction(this, 'FrameResponse', {
      comment: 'Content-Security-Policy for the widget frame, framed only by its site',
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(
        [
          `var frameAncestors = ${JSON.stringify(frameAncestorsBySiteKey(props.sites))};`,
          `var framePolicy = ${JSON.stringify(framePolicy(region))};`,
          frameResponseSource,
        ].join('\n'),
      ),
    });

    // The loader and frame keep their names across deploys, so they are cached briefly and
    // invalidated on every deploy.
    const shortCache = new CachePolicy(this, 'ShortCache', {
      comment: 'Short-lived caching for the chat widget loader and frame',
      defaultTtl: Duration.minutes(5),
      minTtl: Duration.seconds(0),
      maxTtl: Duration.hours(1),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });

    const bucketOrigin = S3BucketOrigin.withOriginAccessControl(this.bucket);
    const fromBucket: Omit<BehaviorOptions, 'cachePolicy'> = {
      origin: bucketOrigin,
      viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
      compress: true,
      responseHeadersPolicy: defaultHeaders,
    };

    this.distribution = new Distribution(this, 'Distribution', {
      comment: `Chat widget (${domainName})`,
      domainNames: [domainName],
      certificate,
      minimumProtocolVersion: SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: HttpVersion.HTTP2_AND_3,
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultBehavior: { ...fromBucket, cachePolicy: shortCache },
      additionalBehaviors: {
        [`/${widgetPathPrefix}/frame.html`]: {
          ...fromBucket,
          cachePolicy: shortCache,
          responseHeadersPolicy: frameHeaders,
          functionAssociations: [
            { function: frameResponse, eventType: FunctionEventType.VIEWER_RESPONSE },
          ],
        },
        // Fingerprinted build assets never change at a given path.
        [`/${widgetPathPrefix}/assets/*`]: {
          ...fromBucket,
          cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        },
        '/api/*': {
          origin: new HttpOrigin(`${props.sessionApi.apiId}.execute-api.${region}.${urlSuffix}`, {
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          }),
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          // Forwards the viewer's Origin header, which the Session API checks.
          originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: defaultHeaders,
        },
      },
    });

    const target = RecordTarget.fromAlias(new CloudFrontTarget(this.distribution));
    // The trailing dot names the record absolutely.
    new ARecord(this, 'Record', { zone, recordName: `${domainName}.`, target });
    new AaaaRecord(this, 'Ipv6Record', { zone, recordName: `${domainName}.`, target });

    // Fingerprinted assets are uploaded first and never pruned, so a frame cached before a
    // deploy can still load the assets it references.
    const assets = new BucketDeployment(this, 'DeployAssets', {
      sources: [Source.asset(join(props.widgetDirectory, 'assets'))],
      destinationBucket: this.bucket,
      destinationKeyPrefix: `${widgetPathPrefix}/assets/`,
      prune: false,
      cacheControl: [
        CacheControl.setPublic(),
        CacheControl.maxAge(Duration.days(365)),
        CacheControl.immutable(),
      ],
      memoryLimit: 512,
    });
    const entryPoints = new BucketDeployment(this, 'DeployEntryPoints', {
      sources: [Source.asset(props.widgetDirectory, { exclude: ['assets/**'] })],
      destinationBucket: this.bucket,
      destinationKeyPrefix: `${widgetPathPrefix}/`,
      exclude: ['assets/*'],
      cacheControl: [CacheControl.setPublic(), CacheControl.maxAge(Duration.minutes(5))],
      distribution: this.distribution,
      distributionPaths: [`/${widgetPathPrefix}/*`],
      memoryLimit: 512,
    });
    entryPoints.node.addDependency(assets);

    new CfnOutput(this, 'LoaderUrl', {
      description: 'Script tag source for host pages',
      value: `${props.widgetOrigin}/${widgetPathPrefix}/loader.js`,
    });
    new CfnOutput(this, 'DistributionId', { value: this.distribution.distributionId });

    this.acknowledgeFindings();
  }

  private acknowledgeFindings(): void {
    Validations.of(this.bucket).acknowledge({
      id: 'AwsSolutions::AwsSolutions-S1',
      reason:
        'The bucket holds only the public widget build and is read solely through CloudFront.',
    });

    const distribution = Validations.of(this.distribution);
    distribution.acknowledge({
      id: 'AwsSolutions::AwsSolutions-CFR1',
      reason: 'The widget is embedded on public sites whose visitors may be in any country.',
    });
    distribution.acknowledge({
      id: 'AwsSolutions::AwsSolutions-CFR2',
      reason:
        "WAF's fixed monthly cost is left out by design; the Session API is throttled and the ledger caps spend.",
    });
    distribution.acknowledge({
      id: 'AwsSolutions::AwsSolutions-CFR3',
      reason:
        'Static files and a throttled API with its own access logs; distribution logs would add storage without an operational use.',
    });

    // BucketDeployment and autoDeleteObjects run as CDK-provided Lambda functions whose roles,
    // policies and runtimes the CDK defines.
    const stack = Stack.of(this);
    const bucketLogicalId = stack.resolve(
      stack.getLogicalId(this.bucket.node.defaultChild as CfnBucket),
    ) as string;
    const deploymentWildcards = [
      'Action::s3:Abort*',
      'Action::s3:DeleteObject*',
      'Action::s3:GetBucket*',
      'Action::s3:GetObject*',
      'Action::s3:List*',
      'Resource::*',
      `Resource::<${bucketLogicalId}.Arn>/*`,
      `Resource::arn:aws:s3:::cdk-hnb659fds-assets-${stack.account}-${stack.region}/*`,
    ];
    const providedFunctions = stack.node.children.filter(
      (child) =>
        child.node.id.startsWith('Custom::CDKBucketDeployment') ||
        child.node.id.startsWith('Custom::S3AutoDeleteObjects'),
    );
    for (const providedFunction of providedFunctions) {
      const findings = Validations.of(providedFunction);
      findings.acknowledge({
        id: 'AwsSolutions::AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole]',
        reason: 'The basic execution role only lets the CDK-provided function write its own logs.',
      });
      for (const wildcard of deploymentWildcards) {
        findings.acknowledge({
          id: `AwsSolutions::AwsSolutions-IAM5[${wildcard}]`,
          reason:
            'The CDK grants its deployment function object actions on the widget bucket and the CDK asset bucket, and CloudFront invalidation, which it scopes with wildcards.',
        });
      }
      findings.acknowledge({
        id: 'AwsSolutions::AwsSolutions-L1',
        reason: 'The CDK sets the runtime of its provided functions.',
      });
    }
  }
}

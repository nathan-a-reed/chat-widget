import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import type { EnvironmentName } from '../lib/config.ts';
import { appTemplate, config } from './templates.ts';

interface HeadersPolicy {
  Comment: string;
  SecurityHeadersConfig: {
    ContentSecurityPolicy?: { ContentSecurityPolicy: string };
    FrameOptions?: { FrameOption: string };
    StrictTransportSecurity?: { Preload: boolean; IncludeSubdomains: boolean };
    ContentTypeOptions?: unknown;
    ReferrerPolicy?: unknown;
  };
  CustomHeadersConfig: { Items: { Header: string; Value: string }[] };
}

function headersPolicies(template: Template): HeadersPolicy[] {
  return Object.values(template.findResources('AWS::CloudFront::ResponseHeadersPolicy')).map(
    (policy) =>
      (policy as { Properties: { ResponseHeadersPolicyConfig: HeadersPolicy } }).Properties
        .ResponseHeadersPolicyConfig,
  );
}

function policyWithComment(template: Template, pattern: RegExp): HeadersPolicy {
  const policy = headersPolicies(template).find((candidate) => pattern.test(candidate.Comment));
  if (!policy) {
    throw new Error(`No headers policy matching ${String(pattern)}`);
  }
  return policy;
}

function customHeader(policy: HeadersPolicy, name: string): string | undefined {
  return policy.CustomHeadersConfig.Items.find((item) => item.Header === name)?.Value;
}

describe('WidgetHosting', () => {
  it('sends the security standard’s headers on every policy', () => {
    for (const policy of headersPolicies(appTemplate('prod'))) {
      expect(policy.SecurityHeadersConfig.StrictTransportSecurity).toMatchObject({
        Preload: true,
        IncludeSubdomains: true,
      });
      expect(policy.SecurityHeadersConfig.ContentTypeOptions).toBeDefined();
      expect(policy.SecurityHeadersConfig.ReferrerPolicy).toBeDefined();
      expect(customHeader(policy, 'Permissions-Policy')).toBeDefined();
    }
  });

  it('forbids framing and the microphone everywhere except the frame', () => {
    const policy = policyWithComment(appTemplate('prod'), /except the frame/);

    expect(policy.SecurityHeadersConfig.ContentSecurityPolicy?.ContentSecurityPolicy).toContain(
      "frame-ancestors 'none'",
    );
    expect(policy.SecurityHeadersConfig.FrameOptions?.FrameOption).toBe('DENY');
    expect(customHeader(policy, 'Permissions-Policy')).toContain('microphone=()');
  });

  it('lets the frame use the microphone and leaves its framing to the response function', () => {
    const policy = policyWithComment(appTemplate('prod'), /widget frame/);

    expect(policy.SecurityHeadersConfig.FrameOptions).toBeUndefined();
    expect(policy.SecurityHeadersConfig.ContentSecurityPolicy).toBeUndefined();
    expect(customHeader(policy, 'Permissions-Policy')).toContain('microphone=(self)');
    appTemplate('prod').hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: {
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: '/v1/frame.html',
            FunctionAssociations: [Match.objectLike({ EventType: 'viewer-response' })],
          }),
        ]),
      },
    });
  });

  it.each([
    ['test', 'noindex'],
    ['prod', undefined],
  ] as const)('sets X-Robots-Tag in %s to %s', (environment, expected) => {
    for (const policy of headersPolicies(appTemplate(environment))) {
      expect(customHeader(policy, 'X-Robots-Tag')).toBe(expected);
    }
  });

  it('routes /api/* uncached to the Session API with the viewer’s Origin header', () => {
    const template = appTemplate('prod');
    const distributions = Object.values(template.findResources('AWS::CloudFront::Distribution'));
    const distribution = (
      distributions[0] as {
        Properties: {
          DistributionConfig: {
            CacheBehaviors: Record<string, unknown>[];
            Origins: { Id: string; DomainName: unknown }[];
          };
        };
      }
    ).Properties.DistributionConfig;
    const api = distribution.CacheBehaviors.find((behavior) => behavior.PathPattern === '/api/*');

    expect(api).toMatchObject({
      // Managed CachingDisabled and AllViewerExceptHostHeader policies.
      CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
      OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac',
      ViewerProtocolPolicy: 'https-only',
    });
    const origin = distribution.Origins.find((candidate) => candidate.Id === api?.TargetOriginId);
    expect(JSON.stringify(origin?.DomainName)).toMatch(/"Ref":"SessionApi[0-9A-F]+".*execute-api/);
  });

  it('keeps the bucket private and serves it through origin access control', () => {
    const template = appTemplate('prod');

    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
  });

  it.each(['test', 'prod'] as const)(
    'serves %s on the widget origin’s host',
    (environment: EnvironmentName) => {
      const template = appTemplate(environment);
      const host = new URL(config.environments[environment].widgetOrigin).hostname;

      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({ Aliases: [host] }),
      });
      template.hasResourceProperties('AWS::CertificateManager::Certificate', { DomainName: host });
      for (const type of ['A', 'AAAA']) {
        template.hasResourceProperties('AWS::Route53::RecordSet', { Name: `${host}.`, Type: type });
      }
    },
  );
});

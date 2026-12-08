import { Match, Template } from 'aws-cdk-lib/assertions';
import type { CfnKey } from 'aws-cdk-lib/aws-kms';
import { describe, expect, it } from 'vitest';
import { addChatWidget } from '../lib/chat-widget-app.ts';
import { loadConfig, type EnvironmentName } from '../lib/config.ts';
import type { DataStack } from '../lib/stacks/data-stack.ts';
import { createTestApp, exampleVariables } from './fixtures.ts';

function dataStack(environment: EnvironmentName): { stack: DataStack; template: Template } {
  const stack = addChatWidget(createTestApp(), loadConfig(exampleVariables))[environment]?.data;
  if (!stack) {
    throw new Error(`No ${environment} stage`);
  }
  return { stack, template: Template.fromStack(stack) };
}

const statefulTypes = ['AWS::DynamoDB::Table', 'AWS::KMS::Key', 'AWS::S3::Bucket'];

describe('DataStack', () => {
  it('encrypts transcripts with the customer-managed transcript key', () => {
    const { stack, template } = dataStack('prod');
    const keyId = stack.getLogicalId(stack.transcriptKey.node.defaultChild as CfnKey);

    template.hasResourceProperties('AWS::DynamoDB::Table', {
      SSESpecification: {
        SSEEnabled: true,
        SSEType: 'KMS',
        KMSMasterKeyId: { 'Fn::GetAtt': [keyId, 'Arn'] },
      },
    });
    template.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });
  });

  it('encrypts the ledger at rest', () => {
    const { template } = dataStack('prod');
    const tables = Object.values(template.findResources('AWS::DynamoDB::Table'));

    expect(tables).toHaveLength(2);
    for (const table of tables) {
      expect(table).toHaveProperty('Properties.SSESpecification.SSEEnabled', true);
    }
  });

  it('blocks public access to the config bucket and denies requests without TLS', () => {
    const { template } = dataStack('prod');

    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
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

  it('expires ledger and transcript items through expiresAt', () => {
    const { template } = dataStack('prod');

    template.resourcePropertiesCountIs(
      'AWS::DynamoDB::Table',
      { TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true } },
      2,
    );
  });

  it('retains and protects stateful resources in prod', () => {
    const { template } = dataStack('prod');

    for (const type of statefulTypes) {
      for (const resource of Object.values(template.findResources(type))) {
        expect(resource).toHaveProperty('DeletionPolicy', 'Retain');
      }
    }
    template.resourcePropertiesCountIs(
      'AWS::DynamoDB::Table',
      {
        DeletionProtectionEnabled: true,
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      },
      2,
    );
  });

  it('destroys stateful resources in test', () => {
    const { template } = dataStack('test');

    for (const type of statefulTypes) {
      for (const resource of Object.values(template.findResources(type))) {
        expect(resource).toHaveProperty('DeletionPolicy', 'Delete');
      }
    }
    template.resourcePropertiesCountIs(
      'AWS::DynamoDB::Table',
      { DeletionProtectionEnabled: false },
      2,
    );
  });
});

import { Duration, RemovalPolicy, Stack, Validations, type StackProps } from 'aws-cdk-lib';
import { AttributeType, BillingMode, Table, TableEncryption } from 'aws-cdk-lib/aws-dynamodb';
import { Key } from 'aws-cdk-lib/aws-kms';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import type { EnvironmentConfig } from '../config.ts';

export interface DataStackProps extends StackProps {
  readonly environmentConfig: EnvironmentConfig;
}

/**
 * Stateful resources: the usage ledger and transcript tables, their KMS key and
 * the config bucket. Kept apart from the app stack so that stack can be replaced freely.
 */
export class DataStack extends Stack {
  /**
   * Counters for every usage limit, and session records. Items are keyed by
   * `pk` (`<scope>#<id>`, such as `visitor#<id>` or `session#<id>`) and `sk`
   * (the period or window), and expire through `expiresAt`.
   */
  public readonly ledgerTable: Table;
  /** One item per conversation turn, keyed by session (`pk`) and turn (`sk`); expires through `expiresAt`. */
  public readonly transcriptTable: Table;
  public readonly transcriptKey: Key;
  /** Site registry, agent definitions and knowledge, deployed from this repository. */
  public readonly configBucket: Bucket;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    const { retainData } = props.environmentConfig;
    const removalPolicy = retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const tableProps = {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      sortKey: { name: 'sk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: retainData },
      deletionProtection: retainData,
      removalPolicy,
    };

    this.ledgerTable = new Table(this, 'LedgerTable', {
      ...tableProps,
      encryption: TableEncryption.AWS_MANAGED,
    });

    // A customer-managed key records every decrypt of a transcript in CloudTrail.
    this.transcriptKey = new Key(this, 'TranscriptKey', {
      description: 'Encrypts chat widget transcripts',
      enableKeyRotation: true,
      pendingWindow: Duration.days(7),
      removalPolicy,
    });

    this.transcriptTable = new Table(this, 'TranscriptTable', {
      ...tableProps,
      encryption: TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.transcriptKey,
    });

    this.configBucket = new Bucket(this, 'ConfigBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy,
      autoDeleteObjects: !retainData,
    });

    Validations.of(this.configBucket).acknowledge({
      id: 'AwsSolutions::AwsSolutions-S1',
      reason:
        'The bucket holds only configuration built from this repository, whose history records every change; access logs would add storage with no operational use.',
    });
    if (!retainData) {
      for (const table of [this.ledgerTable, this.transcriptTable]) {
        Validations.of(table).acknowledge({
          id: 'AwsSolutions::AwsSolutions-DDB3',
          reason:
            'Test data is disposable and destroyed with the stack; point-in-time recovery is enabled in prod.',
        });
      }
    }
  }
}

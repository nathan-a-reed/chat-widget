import { Stack } from 'aws-cdk-lib';

/**
 * Stateful resources: the usage ledger and transcript tables, their KMS key and
 * the config bucket. Kept apart from the app stack so that stack can be replaced freely.
 */
export class DataStack extends Stack {}

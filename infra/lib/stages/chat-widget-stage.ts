import { Stage, type StageProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { stackName, stackTags, type ChatWidgetConfig, type EnvironmentName } from '../config.ts';
import { AppStack } from '../stacks/app-stack.ts';
import { DataStack } from '../stacks/data-stack.ts';

export interface ChatWidgetStageProps extends StageProps {
  readonly environment: EnvironmentName;
  readonly config: ChatWidgetConfig;
}

/** The widget's stacks for one environment. */
export class ChatWidgetStage extends Stage {
  public readonly data: DataStack;
  public readonly app: AppStack;

  constructor(scope: Construct, id: string, props: ChatWidgetStageProps) {
    super(scope, id, props);
    const { environment, config } = props;
    const tags = stackTags(config, environment);
    const environmentConfig = config.environments[environment];

    this.data = new DataStack(this, 'Data', {
      stackName: stackName(environment, 'Data'),
      tags,
      terminationProtection: environmentConfig.retainData,
      environmentConfig,
    });
    this.app = new AppStack(this, 'App', {
      stackName: stackName(environment, 'App'),
      tags,
      environmentConfig,
      agent: config.agent,
      ledgerTable: this.data.ledgerTable,
    });
  }
}

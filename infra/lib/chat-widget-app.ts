import { Validations, type App } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { stageName, type ChatWidgetConfig, type EnvironmentName } from './config.ts';
import { ChatWidgetStage } from './stages/chat-widget-stage.ts';

export type ChatWidgetApp = Partial<Record<EnvironmentName, ChatWidgetStage>>;

/** Adds a stage for each environment that has an account ID. */
export function addChatWidget(app: App, config: ChatWidgetConfig): ChatWidgetApp {
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));

  const stages: ChatWidgetApp = {};
  for (const [environment, account] of Object.entries(config.accounts) as [
    EnvironmentName,
    string,
  ][]) {
    stages[environment] = new ChatWidgetStage(app, stageName(environment), {
      env: { account, region: config.region },
      environment,
      config,
    });
  }
  return stages;
}

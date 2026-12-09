import { Template } from 'aws-cdk-lib/assertions';
import { expect } from 'vitest';
import { addChatWidget } from '../lib/chat-widget-app.ts';
import { loadConfig, type EnvironmentName } from '../lib/config.ts';
import { createTestApp, exampleVariables } from './fixtures.ts';

export const config = loadConfig(exampleVariables);

export function appTemplate(environment: EnvironmentName): Template {
  const stack = addChatWidget(createTestApp(), config)[environment]?.app;
  if (!stack) {
    throw new Error(`No ${environment} stage`);
  }
  return Template.fromStack(stack);
}

export interface Statement {
  Action: string | string[];
  Resource: unknown;
}

interface PolicyResource {
  Properties: { PolicyDocument: { Statement: Statement[] }; Roles: { Ref: string }[] };
}

/** Statements of the policy attached to the role whose logical ID starts with `rolePrefix`. */
export function rolePolicyStatements(template: Template, rolePrefix: string): Statement[] {
  const policies = Object.values(template.findResources('AWS::IAM::Policy')).filter((policy) =>
    (policy as PolicyResource).Properties.Roles.some((role) => role.Ref.startsWith(rolePrefix)),
  );
  expect(policies).toHaveLength(1);
  return (policies[0] as PolicyResource).Properties.PolicyDocument.Statement;
}

export function statementsWithActionPrefix(statements: Statement[], prefix: string): Statement[] {
  return statements.filter((statement) =>
    [statement.Action].flat().some((action) => action.startsWith(prefix)),
  );
}

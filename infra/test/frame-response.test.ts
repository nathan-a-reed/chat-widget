import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { appTemplate } from './templates.ts';

type Querystring = Record<string, { value: string; multiValue?: { value: string }[] }>;

interface ResponseEvent {
  request: { querystring: Querystring };
  response: { statusCode: number; headers: Record<string, { value: string }> };
}

type Handler = (event: ResponseEvent) => ResponseEvent['response'];

// The function as synthesized for test, with the site lookup the stack generates. CloudFront
// Functions are plain scripts with a global `handler`, so the code runs in a fresh context.
function testHandler(): Handler {
  const functions = Object.values(appTemplate('test').findResources('AWS::CloudFront::Function'));
  expect(functions).toHaveLength(1);
  const code = (functions[0] as { Properties: { FunctionCode: string } }).Properties.FunctionCode;
  return runInNewContext(`${code}\nhandler;`, {}) as Handler;
}

const handler = testHandler();

function policyFor(querystring: Querystring): string {
  const response = handler({
    request: { querystring },
    response: { statusCode: 200, headers: { 'content-type': { value: 'text/html' } } },
  });
  return response.headers['content-security-policy']?.value ?? '';
}

function frameAncestors(policy: string): string | undefined {
  return policy
    .split('; ')
    .find((directive) => directive.startsWith('frame-ancestors '))
    ?.slice('frame-ancestors '.length);
}

describe('frame response function', () => {
  it("lets the site key's allowed origins frame the widget", () => {
    const policy = policyFor({ siteKey: { value: 'pk_test_portfolio' } });

    expect(frameAncestors(policy)).toBe('https://test.nathanreed.dev');
  });

  it.each([
    ['an unknown site key', { siteKey: { value: 'pk_test_unknown' } }],
    ['another environment’s key', { siteKey: { value: 'pk_live_portfolio' } }],
    ['no site key', {}],
    ['an inherited property name', { siteKey: { value: '__proto__' } }],
    [
      'a repeated site key',
      {
        siteKey: {
          value: 'pk_test_portfolio',
          multiValue: [{ value: 'pk_test_portfolio' }, { value: 'pk_test_other' }],
        },
      },
    ],
  ])('lets nothing frame the widget for %s', (_case, querystring: Querystring) => {
    expect(frameAncestors(policyFor(querystring))).toBe("'none'");
  });

  it('limits connections to the frame’s origin and the AgentCore WebSocket host', () => {
    const policy = policyFor({ siteKey: { value: 'pk_test_portfolio' } });

    expect(policy).toContain("connect-src 'self' wss://bedrock-agentcore.us-east-1.amazonaws.com;");
    expect(policy).toMatch(/^default-src 'self';/);
    expect(policy).not.toMatch(/unsafe-inline|unsafe-eval/);
  });

  it('keeps the response’s other headers', () => {
    const response = handler({
      request: { querystring: {} },
      response: { statusCode: 200, headers: { 'content-type': { value: 'text/html' } } },
    });

    expect(response.headers['content-type']).toEqual({ value: 'text/html' });
  });
});

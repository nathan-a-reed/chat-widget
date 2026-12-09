import { describe, expect, it, vi } from 'vitest';
import { SessionRefused } from '../features/conversation/session-refused.ts';
import { requestSession, sessionRequestFrom, type SessionRequest } from './session-url.ts';

const request: SessionRequest = {
  siteKey: 'pk_test_example',
  agent: 'guide',
  hostOrigin: 'https://www.example.test',
};

function answering(status: number, body: unknown) {
  return vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
}

async function refusal(promise: Promise<string>) {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(SessionRefused);
  return (error as SessionRefused).event;
}

describe('sessionRequestFrom', () => {
  it('reads the site key and agent the loader put on the frame URL', () => {
    expect(sessionRequestFrom('?siteKey=pk_test_example&agent=guide', request.hostOrigin)).toEqual(
      request,
    );
  });

  it('gives none without a host origin, site key or agent', () => {
    expect(sessionRequestFrom('?siteKey=pk_test_example&agent=guide', undefined)).toBe(undefined);
    expect(sessionRequestFrom('?agent=guide', request.hostOrigin)).toBe(undefined);
    expect(sessionRequestFrom('?siteKey=pk_test_example&agent=', request.hostOrigin)).toBe(
      undefined,
    );
  });
});

describe('requestSession', () => {
  it('posts the request to the Session API and resolves the agent URL', async () => {
    const fetchSession = answering(200, { url: 'wss://agent.example.test/ws?signed' });

    await expect(requestSession(request, fetchSession)).resolves.toBe(
      'wss://agent.example.test/ws?signed',
    );
    expect(fetchSession).toHaveBeenCalledWith(
      '/api/session',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(request) }),
    );
  });

  it('shows the limit and when it resets', async () => {
    const fetchSession = answering(429, {
      error: 'limit_reached',
      limit: 'global_month',
      resetsAt: '2027-01-01T00:00:00Z',
    });

    expect(await refusal(requestSession(request, fetchSession))).toEqual({
      type: 'limit-reached',
      limit: 'global_month',
      resetsAt: '2027-01-01T00:00:00Z',
    });
  });

  it('ends as paused while the service is paused', async () => {
    const fetchSession = answering(503, { error: 'service_paused' });

    expect(await refusal(requestSession(request, fetchSession))).toEqual({
      type: 'ended',
      reason: 'service_paused',
    });
  });

  it('says the site is not set up when the Session API refuses it', async () => {
    const fetchSession = answering(403, { error: 'site_not_allowed' });

    expect(await refusal(requestSession(request, fetchSession))).toEqual({
      type: 'failed',
      failure: 'site_not_allowed',
    });
  });

  it('says the site is not set up, without a request, when the frame lacks its parameters', async () => {
    const fetchSession = answering(200, { url: 'wss://agent.example.test/ws' });

    expect(await refusal(requestSession(undefined, fetchSession))).toEqual({
      type: 'failed',
      failure: 'site_not_allowed',
    });
    expect(fetchSession).not.toHaveBeenCalled();
  });

  it('fails plainly on an unexpected answer', async () => {
    for (const [status, body] of [
      [500, { error: 'internal' }],
      [502, '<html>Bad gateway</html>'],
      [429, { error: 'limit_reached', limit: 'unknown', resetsAt: null }],
      [200, { url: 'https://not-a-websocket.example.test' }],
    ] as const) {
      const error: unknown = await requestSession(request, answering(status, body)).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(SessionRefused);
    }
  });
});

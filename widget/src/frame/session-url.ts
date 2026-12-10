import { frameParameters } from '../embed/embed-messages.ts';
import { SessionRefused, type RefusalEvent } from '../features/conversation/session-refused.ts';
import type { Limit } from '../protocol/messages.ts';

/** What the frame sends to `POST /api/session`; see `functions/src/start_session/handler.py`. */
export interface SessionRequest {
  readonly siteKey: string;
  readonly agent: string;
  /** The host page's origin, which the site registry must list for the site key. */
  readonly hostOrigin: string;
  /** A voice ID from `protocol/voices.json`; the agent's default speaks without one. */
  readonly voice?: string;
}

const limits = {
  conversation: true,
  visitor_window: true,
  visitor_month: true,
  network_window: true,
  site_month: true,
  global_day: true,
  global_month: true,
} as const satisfies Record<Limit, true>;

function isLimit(value: unknown): value is Limit {
  return typeof value === 'string' && Object.hasOwn(limits, value);
}

function field(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null && name in body
    ? (body as Record<string, unknown>)[name]
    : undefined;
}

const notAllowed: RefusalEvent = { type: 'failed', failure: 'site_not_allowed' };

/** The refusal a Session API response describes, or none for an unexpected one. */
function refusalFrom(body: unknown): RefusalEvent | undefined {
  const limit = field(body, 'limit');
  const resetsAt = field(body, 'resetsAt');
  switch (field(body, 'error')) {
    case 'limit_reached':
      return isLimit(limit) && (typeof resetsAt === 'string' || resetsAt === null)
        ? { type: 'limit-reached', limit, resetsAt }
        : undefined;
    case 'service_paused':
      return { type: 'ended', reason: 'service_paused' };
    case 'site_not_allowed':
      return notAllowed;
    default:
      return undefined;
  }
}

/** The request for this frame, from the parameters the loader put on its URL. */
export function sessionRequestFrom(
  search: string,
  hostOrigin: string | undefined,
): SessionRequest | undefined {
  const parameters = new URLSearchParams(search);
  const siteKey = parameters.get(frameParameters.siteKey);
  const agent = parameters.get(frameParameters.agent);
  if (!siteKey || !agent || hostOrigin === undefined) {
    return undefined;
  }
  return { siteKey, agent, hostOrigin };
}

/**
 * Asks the Session API, on the frame's own origin, for a conversation. Resolves the presigned
 * WebSocket URL; rejects with `SessionRefused` for a refusal the visitor should see, and with
 * another error when the service could not be reached.
 */
export async function requestSession(
  request: SessionRequest | undefined,
  fetchSession: typeof fetch = fetch,
): Promise<string> {
  if (request === undefined) {
    throw new SessionRefused(notAllowed);
  }
  const response = await fetchSession('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    cache: 'no-store',
  });
  const body: unknown = await response.json().catch(() => undefined);
  const url = field(body, 'url');
  if (response.ok && typeof url === 'string' && url.startsWith('wss://')) {
    return url;
  }
  const refusal = refusalFrom(body);
  if (refusal) {
    throw new SessionRefused(refusal);
  }
  throw new Error(`The Session API answered ${String(response.status)}`);
}

/**
 * Resolves the WebSocket URL for a new conversation. In development it points at the mock
 * agent and passes the page's `?scenario=` through, so `frame.html?scenario=limit_reached`
 * shows that scenario.
 */
export function sessionUrlRequester(
  hostOrigin: string | undefined,
  voice: () => string,
): () => Promise<string> {
  if (import.meta.env.DEV) {
    return () => {
      const url = new URL(import.meta.env.VITE_AGENT_URL ?? 'ws://127.0.0.1:8081/ws');
      const scenario = new URLSearchParams(window.location.search).get('scenario');
      if (scenario !== null) {
        url.searchParams.set('scenario', scenario);
      }
      return Promise.resolve(url.href);
    };
  }
  const request = sessionRequestFrom(window.location.search, hostOrigin);
  return () => requestSession(request && { ...request, voice: voice() });
}

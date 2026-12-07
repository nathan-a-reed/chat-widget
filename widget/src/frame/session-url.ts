/**
 * Resolves the WebSocket URL for a new conversation. In development it points at the mock
 * agent and passes the page's `?scenario=` through, so `frame.html?scenario=limit_reached`
 * shows that scenario.
 */
export function requestSessionUrl(): Promise<string> {
  if (import.meta.env.DEV) {
    const url = new URL(import.meta.env.VITE_AGENT_URL ?? 'ws://127.0.0.1:8081/ws');
    const scenario = new URLSearchParams(window.location.search).get('scenario');
    if (scenario !== null) {
      url.searchParams.set('scenario', scenario);
    }
    return Promise.resolve(url.href);
  }
  // TODO(CHAT-21): request a presigned URL from the Session API.
  return Promise.reject(new Error('The Session API is not available yet'));
}

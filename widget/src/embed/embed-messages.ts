/**
 * Messages between the loader on the host page and the frame. They carry visibility and size
 * only; nothing from the conversation crosses to the host page.
 */
export const embedChannel = 'chat-widget';

/** Query parameters the loader puts on the frame's URL. */
export const frameParameters = {
  /** The host page's origin, the only origin the frame talks to. */
  host: 'host',
  siteKey: 'siteKey',
  agent: 'agent',
} as const;

/** From the frame to the loader. */
export type FrameMessage =
  | { readonly channel: typeof embedChannel; readonly type: 'ready' }
  | { readonly channel: typeof embedChannel; readonly type: 'resize'; readonly height: number }
  | { readonly channel: typeof embedChannel; readonly type: 'close' };

/** From the loader to the frame. */
export type LoaderMessage =
  | { readonly channel: typeof embedChannel; readonly type: 'opened' }
  | { readonly channel: typeof embedChannel; readonly type: 'closed' };

function onChannel(data: unknown): data is { channel: string; type: unknown } {
  return (
    typeof data === 'object' &&
    data !== null &&
    'channel' in data &&
    data.channel === embedChannel &&
    'type' in data
  );
}

export function isFrameMessage(data: unknown): data is FrameMessage {
  if (!onChannel(data)) {
    return false;
  }
  if (data.type === 'resize') {
    const height = (data as { height?: unknown }).height;
    return typeof height === 'number' && Number.isFinite(height) && height > 0;
  }
  return data.type === 'ready' || data.type === 'close';
}

export function isLoaderMessage(data: unknown): data is LoaderMessage {
  return onChannel(data) && (data.type === 'opened' || data.type === 'closed');
}

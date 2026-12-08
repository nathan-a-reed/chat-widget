import {
  embedChannel,
  frameParameters,
  isLoaderMessage,
  type FrameMessage,
} from '../embed/embed-messages.ts';

export interface HostConnectionOptions {
  /** The window the loader is in. */
  readonly parent: Window;
  /** The host page's origin; messages to or from any other origin are ignored. */
  readonly hostOrigin: string;
  /** The element whose height the panel should match. */
  readonly content: Element;
  readonly onOpened: () => void;
  readonly onClosed: () => void;
}

export interface HostConnection {
  /** Asks the loader to close the panel. */
  close(): void;
}

/**
 * The host page's origin from the frame's URL, when the frame is embedded by the loader.
 * `frame-ancestors` limits who can embed the frame, so a host that names another origin only
 * stops its own messages from arriving.
 */
export function hostOriginFrom(location: Location, embedded: boolean): string | undefined {
  const host = new URLSearchParams(location.search).get(frameParameters.host);
  if (!embedded || host === null || !URL.canParse(host) || new URL(host).origin !== host) {
    return undefined;
  }
  return host;
}

/** Talks to the loader: reports the content's height and close requests, hears open and close. */
export function connectToHost(options: HostConnectionOptions): HostConnection {
  const { parent, hostOrigin } = options;
  const post = (message: FrameMessage) => {
    parent.postMessage(message, hostOrigin);
  };

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== parent || event.origin !== hostOrigin || !isLoaderMessage(event.data)) {
      return;
    }
    if (event.data.type === 'opened') {
      options.onOpened();
    } else {
      options.onClosed();
    }
  });

  const close = () => {
    post({ channel: embedChannel, type: 'close' });
  };
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      close();
    }
  });

  new ResizeObserver((entries) => {
    const height = entries.at(-1)?.borderBoxSize[0]?.blockSize;
    if (height !== undefined && height > 0) {
      post({ channel: embedChannel, type: 'resize', height });
    }
  }).observe(options.content);

  post({ channel: embedChannel, type: 'ready' });
  return { close };
}

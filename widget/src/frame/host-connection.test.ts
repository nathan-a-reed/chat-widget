// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { embedChannel } from '../embed/embed-messages.ts';
import { connectToHost, hostOriginFrom } from './host-connection.ts';

const hostOrigin = 'https://host.example.test';

describe('hostOriginFrom', () => {
  const at = (search: string) => new URL(`https://chat.example.test/frame.html${search}`);

  it('reads the host origin when the frame is embedded', () => {
    expect(hostOriginFrom(at(`?host=${hostOrigin}`) as unknown as Location, true)).toBe(hostOrigin);
  });

  it('gives none when the frame is opened on its own', () => {
    expect(hostOriginFrom(at(`?host=${hostOrigin}`) as unknown as Location, false)).toBe(undefined);
  });

  it('refuses a host that is not a bare origin', () => {
    for (const host of ['*', 'https://host.example.test/page', 'not a url']) {
      const search = `?host=${encodeURIComponent(host)}`;
      expect(hostOriginFrom(at(search) as unknown as Location, true)).toBe(undefined);
    }
  });
});

describe('connectToHost', () => {
  let parent: Window;
  let postMessage: ReturnType<typeof vi.fn>;
  let resized: (height: number) => void;
  const onOpened = vi.fn();
  const onClosed = vi.fn();

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resized = (height) => {
            callback(
              [{ borderBoxSize: [{ blockSize: height }] } as unknown as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            );
          };
        }
        observe() {
          // The test reports sizes through `resized`.
        }
      },
    );
    // A real window stands in for the host page, since MessageEvent only accepts windows.
    const standIn = document.createElement('iframe');
    document.body.append(standIn);
    if (!standIn.contentWindow) {
      throw new Error('jsdom created no window for the iframe');
    }
    parent = standIn.contentWindow;
    postMessage = vi.fn();
    parent.postMessage = postMessage as unknown as Window['postMessage'];
    onOpened.mockClear();
    onClosed.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function connect() {
    return connectToHost({ parent, hostOrigin, content: document.body, onOpened, onClosed });
  }

  function receive(data: unknown, origin = hostOrigin, source: Window = parent) {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
  }

  it('announces itself and reports its height to the host origin only', () => {
    connect();

    resized(240);

    expect(postMessage.mock.calls).toEqual([
      [{ channel: embedChannel, type: 'ready' }, hostOrigin],
      [{ channel: embedChannel, type: 'resize', height: 240 }, hostOrigin],
    ]);
  });

  it('asks the host to close from the close action and the Escape key', () => {
    const host = connect();

    host.close();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(postMessage.mock.calls.slice(1)).toEqual([
      [{ channel: embedChannel, type: 'close' }, hostOrigin],
      [{ channel: embedChannel, type: 'close' }, hostOrigin],
    ]);
  });

  it('hears the panel open and close', () => {
    connect();

    receive({ channel: embedChannel, type: 'opened' });
    receive({ channel: embedChannel, type: 'closed' });

    expect(onOpened).toHaveBeenCalledOnce();
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it('ignores messages from another origin or another window', () => {
    connect();
    const closed = { channel: embedChannel, type: 'closed' };

    receive(closed, 'https://attacker.example.test');
    receive(closed, hostOrigin, window);
    receive({ channel: embedChannel, type: 'close' });

    expect(onClosed).not.toHaveBeenCalled();
  });
});

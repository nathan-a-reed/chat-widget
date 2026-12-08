// @vitest-environment jsdom
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { embedChannel } from '../embed/embed-messages.ts';
import { loaderMessages } from '../i18n/loader-messages.ts';
import { mountLauncher } from './launcher.ts';

const frameOrigin = 'https://chat.example.test';
const messages = loaderMessages.en;

function loaderScript() {
  const script = document.createElement('script');
  script.src = `${frameOrigin}/v1/loader.js`;
  script.dataset.siteKey = 'pk_test_example';
  script.dataset.agent = 'portfolio-guide';
  return script;
}

describe('launcher', () => {
  let root: ShadowRoot;

  beforeEach(() => {
    root = mountLauncher({ script: loaderScript(), framePath: 'frame.html', messages });
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function launcher() {
    // Testing Library queries any parent node, though its types ask for an element.
    return within(root as unknown as HTMLElement).getByRole('button', { name: messages.launcher });
  }

  function frame() {
    const element = root.querySelector('iframe');
    if (!element?.contentWindow) {
      throw new Error('The frame has not been created');
    }
    return { element, window: element.contentWindow };
  }

  /** A message as the browser delivers it to the host page. */
  function receive(data: unknown, origin = frameOrigin, source: Window = frame().window) {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
  }

  it('draws only the launcher until the first click', () => {
    expect(launcher().getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('iframe')).toBeNull();
  });

  it('creates the frame with the microphone allowed on the first click', async () => {
    await userEvent.click(launcher());

    const { element } = frame();
    expect(element.allow).toBe('microphone');
    expect(element.title).toBe(messages.frameTitle);
    const src = new URL(element.src);
    expect(`${src.origin}${src.pathname}`).toBe(`${frameOrigin}/v1/frame.html`);
    expect(Object.fromEntries(src.searchParams)).toEqual({
      host: window.location.origin,
      siteKey: 'pk_test_example',
      agent: 'portfolio-guide',
    });
    expect(launcher().getAttribute('aria-expanded')).toBe('true');
  });

  it('tells the frame it opened and closed once it is ready, to the frame origin only', async () => {
    await userEvent.click(launcher());
    const postMessage = vi.spyOn(frame().window, 'postMessage');
    await userEvent.click(launcher());
    await userEvent.click(launcher());
    expect(postMessage).not.toHaveBeenCalled();

    receive({ channel: embedChannel, type: 'ready' });
    await userEvent.click(launcher());

    expect(postMessage.mock.calls).toEqual([
      [{ channel: embedChannel, type: 'opened' }, frameOrigin],
      [{ channel: embedChannel, type: 'closed' }, frameOrigin],
    ]);
    expect(root.querySelector<HTMLElement>('.panel')?.hidden).toBe(true);
    expect(root.querySelectorAll('iframe')).toHaveLength(1);
  });

  it('resizes the frame to the height it reports', async () => {
    await userEvent.click(launcher());

    receive({ channel: embedChannel, type: 'resize', height: 312.4 });

    expect(frame().element.style.blockSize).toBe('313px');
  });

  it('closes and returns focus to the launcher when the frame asks', async () => {
    await userEvent.click(launcher());

    receive({ channel: embedChannel, type: 'close' });

    expect(launcher().getAttribute('aria-expanded')).toBe('false');
    expect(root.activeElement).toBe(launcher());
  });

  it('ignores messages from another origin or another window', async () => {
    await userEvent.click(launcher());
    const close = { channel: embedChannel, type: 'close' };

    receive(close, 'https://attacker.example.test');
    receive(close, frameOrigin, window);
    receive({ channel: 'other', type: 'close' });
    receive({ channel: embedChannel, type: 'resize', height: -1 });

    expect(launcher().getAttribute('aria-expanded')).toBe('true');
    expect(frame().element.style.blockSize).toBe('');
  });
});

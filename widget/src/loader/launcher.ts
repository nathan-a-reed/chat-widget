import {
  embedChannel,
  frameParameters,
  isFrameMessage,
  type LoaderMessage,
} from '../embed/embed-messages.ts';
import type { LoaderMessages } from '../i18n/loader-messages.ts';
import paletteCss from '../styles/tokens/palettes/graphite.css?raw';
import scaleCss from '../styles/tokens/scale.css?raw';
import launcherCss from './launcher.css?raw';

// The token files target the document root; in the shadow root the host element plays that part.
const styles = `${scaleCss.replaceAll(':root', ':host')}\n${paletteCss}\n${launcherCss}`;

export interface LauncherOptions {
  /** The loader's own script tag, which carries `data-site-key` and `data-agent`. */
  readonly script: HTMLScriptElement;
  /** Path of the frame, resolved against the loader's URL. */
  readonly framePath: string;
  readonly messages: LoaderMessages;
}

/** The frame's URL: on the loader's origin, told which host page origin to talk to. */
export function frameUrl(script: HTMLScriptElement, framePath: string): URL {
  const url = new URL(framePath, script.src);
  url.searchParams.set(frameParameters.host, window.location.origin);
  url.searchParams.set(frameParameters.siteKey, script.dataset.siteKey ?? '');
  url.searchParams.set(frameParameters.agent, script.dataset.agent ?? '');
  return url;
}

/**
 * Draws the launcher button on the host page and opens the frame beside it. The frame is
 * created on the first click, so a page that never opens the widget loads nothing more.
 * Returns the shadow root, which is closed to the host page.
 */
export function mountLauncher({ script, framePath, messages }: LauncherOptions): ShadowRoot {
  const url = frameUrl(script, framePath);
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  // A constructed sheet, because host pages' CSP may forbid <style> elements.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles);
  root.adoptedStyleSheets = [sheet];

  const widget = document.createElement('div');
  widget.className = 'widget';
  widget.dataset.palette = 'graphite';
  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.id = 'chat-widget-panel';
  panel.hidden = true;
  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.className = 'launcher';
  launcher.textContent = messages.launcher;
  launcher.setAttribute('aria-expanded', 'false');
  launcher.setAttribute('aria-controls', panel.id);
  widget.append(panel, launcher);
  root.append(widget);

  let frame: HTMLIFrameElement | undefined;
  let frameReady = false;
  let open = false;

  // Until the frame says it is ready, its window is still about:blank and would refuse them.
  const post = (type: LoaderMessage['type']) => {
    const message: LoaderMessage = { channel: embedChannel, type };
    if (frameReady) {
      frame?.contentWindow?.postMessage(message, url.origin);
    }
  };

  const createFrame = () => {
    const created = document.createElement('iframe');
    created.className = 'frame';
    created.src = url.href;
    created.title = messages.frameTitle;
    created.allow = 'microphone';
    panel.append(created);

    window.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (
        event.source !== created.contentWindow ||
        event.origin !== url.origin ||
        !isFrameMessage(event.data)
      ) {
        return;
      }
      switch (event.data.type) {
        case 'ready':
          frameReady = true;
          post(open ? 'opened' : 'closed');
          break;
        case 'resize':
          created.style.blockSize = `${String(Math.ceil(event.data.height))}px`;
          break;
        case 'close':
          setOpen(false);
          launcher.focus();
          break;
      }
    });
    return created;
  };

  const setOpen = (next: boolean) => {
    open = next;
    if (open && !frame) {
      frame = createFrame();
    }
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    post(open ? 'opened' : 'closed');
    if (open) {
      frame?.focus();
    }
  };

  launcher.addEventListener('click', () => {
    setOpen(!open);
  });

  document.body.append(host);
  return root;
}

import { loaderMessages } from '../i18n/loader-messages.ts';
import { mountLauncher } from './launcher.ts';

// currentScript is only set while a classic script runs; the dev server loads this as a module.
const script =
  document.currentScript instanceof HTMLScriptElement
    ? document.currentScript
    : document.querySelector<HTMLScriptElement>('script[data-site-key]');

if (script) {
  const mount = () => {
    mountLauncher({
      script,
      // The dev server serves the frame from the root, not beside this module.
      framePath: import.meta.env.DEV ? '/frame.html' : 'frame.html',
      messages: loaderMessages.en,
    });
  };
  // An async script can run before the body is parsed.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
}

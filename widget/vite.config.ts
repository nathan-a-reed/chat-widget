import { defineConfig } from 'vite';
import { protocolValidators } from './protocol-validators.ts';

export default defineConfig(({ command }) => ({
  // Hosting serves the build under /v1/ (`widgetPathPrefix` in infra/lib/constructs/widget-hosting.ts).
  base: command === 'build' ? '/v1/' : '/',
  plugins: [protocolValidators()],
  build: {
    // AudioWorklet modules load as scripts, and the frame's CSP allows no data: URLs for them.
    assetsInlineLimit: (file) => (file.endsWith('-worklet.js') ? false : undefined),
    rolldownOptions: {
      input: { frame: 'frame.html' },
    },
  },
}));

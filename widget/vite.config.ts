import { defineConfig } from 'vite';
import { protocolValidators } from './protocol-validators.ts';

export default defineConfig({
  plugins: [protocolValidators()],
  build: {
    rolldownOptions: {
      input: { frame: 'frame.html' },
    },
  },
});

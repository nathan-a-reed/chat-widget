import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rolldownOptions: {
      input: { frame: 'frame.html' },
    },
  },
});

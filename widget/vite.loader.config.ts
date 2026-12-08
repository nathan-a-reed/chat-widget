import { defineConfig } from 'vite';

/**
 * The loader is a separate build: one classic script with a stable name, since host pages load
 * it with `<script async>` and it cannot import chunks.
 */
export default defineConfig({
  build: {
    emptyOutDir: false,
    lib: {
      entry: 'src/loader/main.ts',
      formats: ['iife'],
      name: 'chatWidgetLoader',
      fileName: () => 'loader.js',
    },
  },
});

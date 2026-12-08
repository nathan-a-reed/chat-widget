import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** The loader is on every host page, so its size is held under a budget; see CHAT-25. */
const budgetBytes = 5 * 1024;
const path = new URL('../dist/loader.js', import.meta.url);

const size = gzipSync(readFileSync(path), { level: 9 }).length;
console.log(`dist/loader.js: ${String(size)} bytes gzipped (budget ${String(budgetBytes)})`);
if (size > budgetBytes) {
  console.error('The loader is over its size budget.');
  process.exit(1);
}

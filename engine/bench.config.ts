import { join, resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * Builds the accuracy benchmark (`engine/src/bench.ts`) into one file,
 * `engine/installer/build/bench.mjs` (Node 22+). Not shipped: a developer tool, run with
 * `npm run bench -- --dataset <folder>`.
 */

const root = resolve(import.meta.dirname, '..');

export default defineConfig({
  publicDir: false,
  define: {
    __ENGINE_VERSION__: JSON.stringify('bench'),
    __GOOGLE_CLIENT_ID__: JSON.stringify(''),
    __GOOGLE_CLIENT_SECRET__: JSON.stringify(''),
  },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: join(root, 'engine', 'src', 'bench.ts'),
    outDir: join(root, 'engine', 'installer', 'build'),
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'bench.mjs', format: 'es' } },
  },
});

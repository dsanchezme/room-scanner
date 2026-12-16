import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/**
 * Builds the PC engine into one self-contained file, `engine/installer/build/engine.mjs`
 * (Node 22+), for the Windows setup (`engine/installer/`). It is not published on the site: only
 * `dist/engine/version.json`, which the app reads to offer updates. Runs after the app build.
 */

const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'engine', 'installer', 'build');
/**
 * The engine's Google OAuth client (see `engine/src/config.ts`): the id from `.env.production`,
 * the secret from the build environment (a CI secret) or `.env.production.local`, never from a
 * committed file.
 */
const env = loadEnv('production', root, 'ENGINE_');
if (env.ENGINE_GOOGLE_CLIENT_ID && !env.ENGINE_GOOGLE_CLIENT_SECRET) {
  console.warn('ENGINE_GOOGLE_CLIENT_SECRET is not set: this engine build will not offer Google sign-in.');
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };

function writeVersion(): Plugin {
  return {
    name: 'room-scanner-engine-version',
    apply: 'build',
    closeBundle() {
      const dir = join(root, 'dist', 'engine');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'version.json'), JSON.stringify({ version: pkg.version }));
    },
  };
}

export default defineConfig({
  publicDir: false,
  define: {
    __ENGINE_VERSION__: JSON.stringify(pkg.version),
    __GOOGLE_CLIENT_ID__: JSON.stringify(env.ENGINE_GOOGLE_CLIENT_ID ?? ''),
    __GOOGLE_CLIENT_SECRET__: JSON.stringify(env.ENGINE_GOOGLE_CLIENT_SECRET ?? ''),
  },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: join(root, 'engine', 'src', 'main.ts'),
    outDir,
    emptyOutDir: false, // prepare.ts keeps the downloads list and node.exe here
    target: 'node22',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'engine.mjs', format: 'es' } },
  },
  plugins: [writeVersion()],
});

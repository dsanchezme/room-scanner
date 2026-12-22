import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * The commit this build comes from, so Settings can show which build the phone runs: Cloudflare
 * Pages gives it in an environment variable; elsewhere git is asked; 'dev' when neither knows.
 */
function buildCommit(): string {
  const fromPages = process.env.CF_PAGES_COMMIT_SHA;
  if (fromPages) return fromPages.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'dev';
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILD__: JSON.stringify({ commit: buildCommit(), time: Date.now() }),
  },
  // The phone-processing worker imports ONNX Runtime, which needs ES module workers.
  worker: { format: 'es' },
  // three.js (~640 kB) is its own chunk, loaded only when a 3D model is shown.
  build: { chunkSizeWarningLimit: 700 },
  plugins: [
    VitePWA({
      // Updates still apply on their own, but main.ts picks the moment (never mid-upload).
      registerType: 'prompt',
      includeAssets: ['icon.svg'],
      // Fonts are self-hosted (Latin subset only), so the app looks the same offline.
      // The PC engine installer is a download, never served from the app shell.
      // Processing on the phone needs ONNX Runtime's WebAssembly (~15 MB) and the segmentation
      // model (~4.5 MB): too big to download with every update, so they are cached on first use.
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        navigateFallbackDenylist: [/^\/engine\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => /\.wasm$/.test(url.pathname) || url.pathname.startsWith('/models/'),
            handler: 'CacheFirst',
            // U²-Net and the depth model's two parts, ONNX Runtime's WebAssembly, and room to spare.
            options: { cacheName: 'phone-processing', expiration: { maxEntries: 12 } },
          },
        ],
      },
      manifest: {
        name: 'Room Scanner',
        short_name: 'Room Scanner',
        description: 'Guided room capture for 3D models and floor plans / Captura guiada de espacios',
        lang: 'es',
        theme_color: '#0e1116',
        background_color: '#0e1116',
        display: 'standalone',
        orientation: 'portrait',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
    }),
  ],
});

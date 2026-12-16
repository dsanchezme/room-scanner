import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // three.js (~640 kB) is its own chunk, loaded only when a 3D model is shown.
  build: { chunkSizeWarningLimit: 700 },
  plugins: [
    VitePWA({
      // Updates still apply on their own, but main.ts picks the moment (never mid-upload).
      registerType: 'prompt',
      includeAssets: ['icon.svg'],
      // Fonts are self-hosted (Latin subset only), so the app looks the same offline.
      // The PC engine installer is a download, never served from the app shell.
      workbox: { globPatterns: ['**/*.{js,css,html,svg,woff2}'], navigateFallbackDenylist: [/^\/engine\//] },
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

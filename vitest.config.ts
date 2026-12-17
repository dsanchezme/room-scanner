import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify('test') },
  test: {
    environment: 'jsdom',
    setupFiles: ['tests/setup.ts'],
    coverage: { include: ['src/**/*.ts'], exclude: ['src/main.ts', 'src/capture.ts'] },
  },
});

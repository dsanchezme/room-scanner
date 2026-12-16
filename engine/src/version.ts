/** Engine version, set at build time from package.json (`engine/vite.config.ts`). */
declare const __ENGINE_VERSION__: string | undefined;

export const ENGINE_VERSION = typeof __ENGINE_VERSION__ === 'string' ? __ENGINE_VERSION__ : 'dev';

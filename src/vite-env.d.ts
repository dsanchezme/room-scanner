/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Google OAuth client id (public value). When empty, Google sign-in is hidden. */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
}

/** The app's version from package.json, set at build time (`vite.config.ts`). */
declare const __APP_VERSION__: string;

/** Which build this is: its commit (short) and when it was built (epoch ms), set in `vite.config.ts`. */
declare const __APP_BUILD__: { commit: string; time: number };

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

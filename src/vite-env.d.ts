/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Google OAuth client id (public value). When empty, Google sign-in is hidden. */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

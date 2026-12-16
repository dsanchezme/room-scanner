/**
 * Optional Google sign-in with Google Identity Services (token model, no backend).
 *
 * Requests only the `drive.file` scope. The access token lives in memory for this session;
 * nothing is stored on any server. Sign-in is disabled when no OAuth client id is configured,
 * and the app keeps working fully offline without it.
 */

import { DRIVE_SCOPE } from './drive';

export { DRIVE_SCOPE };
const GIS_SRC = 'https://accounts.google.com/gsi/client';
/** Renew the token this long before it expires. */
const EXPIRY_MARGIN_MS = 60_000;
const SIGNED_IN_KEY = 'room-scanner.googleSignedIn';

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
}
interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void;
}
interface GoogleOAuth2 {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: { type: string }) => void;
  }): TokenClient;
  revoke(token: string, done?: () => void): void;
}
declare global {
  interface Window {
    google?: { accounts: { oauth2: GoogleOAuth2 } };
  }
}

export const GOOGLE_CLIENT_ID: string = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '';

export function isGoogleConfigured(clientId = GOOGLE_CLIENT_ID) {
  return /\.apps\.googleusercontent\.com$/.test(clientId);
}

/** True if a token is present and not about to expire. */
export function isTokenValid(token: { value: string; expiresAt: number } | null, now = Date.now()) {
  return !!token && token.expiresAt - EXPIRY_MARGIN_MS > now;
}

let scriptPromise: Promise<GoogleOAuth2> | null = null;
let token: { value: string; expiresAt: number } | null = null;
const tokenListeners = new Set<() => void>();

/**
 * Calls `listener` each time a new access token arrives (after a sign-in or a renewal), so work
 * that needs Google can start without its own button. Returns a function that stops it.
 */
export function onToken(listener: () => void): () => void {
  tokenListeners.add(listener);
  return () => tokenListeners.delete(listener);
}

function loadGis(): Promise<GoogleOAuth2> {
  scriptPromise ??= new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve(window.google.accounts.oauth2);
    const script = document.createElement('script');
    script.src = GIS_SRC;
    script.async = true;
    script.onload = () =>
      window.google?.accounts?.oauth2
        ? resolve(window.google.accounts.oauth2)
        : reject(new Error('Google Identity Services did not load'));
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Could not load Google sign-in (offline?)'));
    };
    document.head.append(script);
  });
  return scriptPromise;
}

/** Whether the user chose to connect Google on this device (survives reloads; the token does not). */
export function wantsGoogle() {
  return localStorage.getItem(SIGNED_IN_KEY) === '1';
}

/**
 * Returns a valid access token, asking Google for one if needed. The first call opens Google's
 * consent popup, so it must run from a user gesture (a button click).
 */
export async function getAccessToken(): Promise<string> {
  if (isTokenValid(token)) return token!.value;
  if (!isGoogleConfigured()) throw new Error('Google sign-in is not configured');
  const oauth2 = await loadGis();
  const response = await new Promise<TokenResponse>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: DRIVE_SCOPE,
      callback: resolve,
      error_callback: (e) => reject(new Error(`Google sign-in failed: ${e.type}`)),
    });
    client.requestAccessToken({ prompt: wantsGoogle() ? '' : 'consent' });
  });
  if (!response.access_token) throw new Error(`Google sign-in failed: ${response.error ?? 'no token'}`);
  token = { value: response.access_token, expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000 };
  localStorage.setItem(SIGNED_IN_KEY, '1');
  // After returning, so the caller's own work starts first.
  queueMicrotask(() => tokenListeners.forEach((listener) => listener()));
  return token.value;
}

/** Revokes the token and forgets the connection on this device. */
export async function signOut() {
  localStorage.removeItem(SIGNED_IN_KEY);
  const current = token;
  token = null;
  if (current && window.google?.accounts?.oauth2) {
    await new Promise<void>((resolve) => window.google!.accounts.oauth2.revoke(current.value, resolve));
  }
}

/** Whether a token is ready to use now, without any popup (for work that runs on its own). */
export function hasToken() {
  return isTokenValid(token);
}

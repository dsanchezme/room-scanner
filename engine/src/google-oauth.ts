import { createHash, randomBytes } from 'node:crypto';
import { DRIVE_SCOPE } from '../../src/drive';

/**
 * The engine's own Google sign-in, so it can keep processing Drive captures when no browser is
 * open. It is Google's flow for installed apps: the user signs in once in the browser, Google
 * sends a one-time code to the engine on this PC (loopback redirect, protected by `state` and
 * PKCE), and the engine trades it for a refresh token that it keeps. From then on it asks Google
 * for a short-lived access token whenever it needs one, without the user.
 *
 * The OAuth client is a "Desktop app" client of the same Google Cloud project as the app, so it
 * sees the same files under the `drive.file` scope. For installed apps Google does not treat the
 * client secret as confidential (it ships inside the app); PKCE is what protects the code.
 */

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
/** How long a sign-in started from the app may take before its code is refused. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
/** Refresh access tokens this long before Google says they expire. */
const EXPIRY_MARGIN_MS = 60 * 1000;

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export const isClientConfigured = (client: GoogleClient) =>
  /\.apps\.googleusercontent\.com$/.test(client.clientId) && client.clientSecret.length > 0;

const base64url = (bytes: Buffer) => bytes.toString('base64url');

/** A PKCE verifier and its S256 challenge (RFC 7636). */
export function pkcePair(random: (n: number) => Buffer = randomBytes): { verifier: string; challenge: string } {
  const verifier = base64url(random(32));
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
}

export function authUrl(client: GoogleClient, redirectUri: string, state: string, challenge: string): string {
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: DRIVE_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    // A refresh token is only issued with offline access, and again only on consent.
    access_type: 'offline',
    prompt: 'consent',
  });
  return `${AUTH_URL}?${params}`;
}

export interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export class GoogleAuthError extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

/** What the engine keeps on disk: only the refresh token and who it belongs to. */
export interface StoredGrant {
  refreshToken: string;
  email: string | null;
  connectedAt: string;
}

export interface GrantStore {
  load(): Promise<StoredGrant | null>;
  save(grant: StoredGrant): Promise<void>;
  clear(): Promise<void>;
}

export type FetchFn = typeof fetch;

export interface GoogleStatus {
  /** The engine was built with (or configured for) an OAuth client. */
  configured: boolean;
  connected: boolean;
  email: string | null;
  /** Why the last token refresh failed (e.g. `revoked`), until the user connects again. */
  problem: string | null;
}

/**
 * Holds the engine's Google authorization: starts and finishes sign-ins, keeps the refresh
 * token through `store`, and hands out access tokens.
 */
export class GoogleAuth {
  private grant: StoredGrant | null = null;
  private access: { token: string; expiresAt: number } | null = null;
  private problem: string | null = null;
  private readonly pending = new Map<string, { verifier: string; redirectUri: string; createdAt: number }>();

  constructor(
    private readonly client: GoogleClient,
    private readonly store: GrantStore,
    private readonly fetchFn: FetchFn = (...args) => fetch(...args),
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    this.grant = await this.store.load();
  }

  get configured() {
    return isClientConfigured(this.client);
  }

  get connected() {
    return this.configured && this.grant !== null;
  }

  status(): GoogleStatus {
    return {
      configured: this.configured,
      connected: this.connected,
      email: this.grant?.email ?? null,
      problem: this.problem,
    };
  }

  /** Begins a sign-in: the URL the app opens in a new tab. */
  start(redirectUri: string): string {
    if (!this.configured) throw new GoogleAuthError('notConfigured');
    for (const [state, p] of this.pending) {
      if (this.now() - p.createdAt > PENDING_TTL_MS) this.pending.delete(state);
    }
    const state = base64url(randomBytes(16));
    const { verifier, challenge } = pkcePair();
    this.pending.set(state, { verifier, redirectUri, createdAt: this.now() });
    return authUrl(this.client, redirectUri, state, challenge);
  }

  /**
   * Finishes a sign-in with the code Google sent to the redirect URI. The `state` must be one
   * this engine handed out, recently, and is good once.
   */
  async finish(query: URLSearchParams): Promise<void> {
    const state = query.get('state') ?? '';
    const pending = this.pending.get(state);
    this.pending.delete(state);
    if (!pending || this.now() - pending.createdAt > PENDING_TTL_MS) throw new GoogleAuthError('badState');
    const denied = query.get('error');
    if (denied) throw new GoogleAuthError(denied === 'access_denied' ? 'denied' : 'failed', denied);
    const code = query.get('code');
    if (!code) throw new GoogleAuthError('failed', 'No code in the redirect');
    const body = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: pending.verifier,
      redirect_uri: pending.redirectUri,
    });
    if (!body.refresh_token) throw new GoogleAuthError('failed', 'Google sent no refresh token');
    this.remember(body);
    const grant: StoredGrant = {
      refreshToken: body.refresh_token,
      email: await this.lookUpEmail(),
      connectedAt: new Date(this.now()).toISOString(),
    };
    await this.store.save(grant);
    this.grant = grant;
    this.problem = null;
  }

  /** A valid access token, refreshed when needed. Throws when not connected or revoked. */
  async accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt - EXPIRY_MARGIN_MS > this.now()) return this.access.token;
    if (!this.grant) throw new GoogleAuthError('notConnected');
    let body: TokenResponse;
    try {
      body = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.grant.refreshToken });
    } catch (error) {
      if (error instanceof GoogleAuthError && error.code === 'invalid_grant') {
        // Revoked by the user, or expired (Google expires them after 7 days while the OAuth
        // app is in "Testing"): forget it so the app asks the user to connect again.
        this.problem = 'revoked';
        await this.forget();
      }
      throw error;
    }
    return this.remember(body);
  }

  /** Signs the engine out: revokes the grant at Google (best effort) and forgets it. */
  async disconnect(): Promise<void> {
    const grant = this.grant;
    await this.forget();
    this.problem = null;
    if (grant) {
      try {
        await this.fetchFn(REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: grant.refreshToken }),
        });
      } catch {
        // Offline: the user can still remove access in their Google account settings.
      }
    }
  }

  private async forget() {
    this.grant = null;
    this.access = null;
    await this.store.clear();
  }

  private remember(body: TokenResponse): string {
    if (!body.access_token) throw new GoogleAuthError('failed', 'Google sent no access token');
    this.access = { token: body.access_token, expiresAt: this.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  private async tokenRequest(fields: Record<string, string>): Promise<TokenResponse> {
    const res = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...fields,
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
      }),
    });
    let body: TokenResponse = {};
    try {
      body = (await res.json()) as TokenResponse;
    } catch {
      // Not JSON: reported below by status.
    }
    if (!res.ok || body.error) {
      throw new GoogleAuthError(
        body.error ?? `http${res.status}`,
        body.error_description ?? `Token request ${res.status}`,
      );
    }
    return body;
  }

  /** The account's address, shown in the app so the user knows which Drive is used. */
  private async lookUpEmail(): Promise<string | null> {
    try {
      const res = await this.fetchFn('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', {
        headers: { Authorization: `Bearer ${this.access?.token ?? ''}` },
      });
      if (!res.ok) return null;
      return ((await res.json()) as { user?: { emailAddress?: string } }).user?.emailAddress ?? null;
    } catch {
      return null;
    }
  }
}

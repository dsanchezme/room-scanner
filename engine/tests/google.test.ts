import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DriveCapture, DriveModel } from '../../src/drive';
import { DriveSync, type DriveApi, type SyncHost } from '../src/drive-sync';
import {
  authUrl,
  GoogleAuth,
  GoogleAuthError,
  pkcePair,
  PENDING_TTL_MS,
  TOKEN_URL,
  type GrantStore,
  type StoredGrant,
} from '../src/google-oauth';
import { checkRequest, isEngineOrigin, matchRoute } from '../src/http-policy';
import { redirectUri } from '../src/server';
import { PAGE_HEADERS, callbackHtml, pageHtml } from '../src/page';

const CLIENT = { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-test' };
const REDIRECT = redirectUri(47613);

function memoryStore(initial: StoredGrant | null = null): GrantStore & { grant: StoredGrant | null } {
  return {
    grant: initial,
    async load() {
      return this.grant;
    },
    async save(grant) {
      this.grant = grant;
    },
    async clear() {
      this.grant = null;
    },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A fake Google: token endpoint, Drive "about" and revoke. */
function fakeGoogle(tokens: (form: URLSearchParams) => Response) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === TOKEN_URL) return tokens(new URLSearchParams(String(init?.body)));
    if (url.includes('/drive/v3/about')) return json({ user: { emailAddress: 'user@example.com' } });
    return new Response(null, { status: 200 });
  });
}

describe('Google sign-in for the engine', () => {
  it('makes an S256 PKCE challenge from the verifier', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
  });

  it('asks for offline Drive access with PKCE on the loopback redirect', () => {
    const url = new URL(authUrl(CLIENT, REDIRECT, 'st', 'ch'));
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:47613/api/v1/google/callback');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('st');
  });

  it('trades the code for a refresh token it keeps, then refreshes access tokens on its own', async () => {
    let now = 1_000_000;
    const store = memoryStore();
    const fetchFn = fakeGoogle((form) =>
      form.get('grant_type') === 'authorization_code'
        ? json({ access_token: 'a1', expires_in: 3600, refresh_token: 'r1' })
        : json({ access_token: 'a2', expires_in: 3600 }),
    );
    const auth = new GoogleAuth(CLIENT, store, fetchFn, () => now);
    const state = new URL(auth.start(REDIRECT)).searchParams.get('state')!;
    await auth.finish(new URLSearchParams({ state, code: 'c' }));

    const exchange = new URLSearchParams(String(fetchFn.mock.calls[0][1]?.body));
    expect(exchange.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(exchange.get('redirect_uri')).toBe(REDIRECT);
    expect(store.grant).toMatchObject({ refreshToken: 'r1', email: 'user@example.com' });
    expect(auth.status()).toEqual({ configured: true, connected: true, email: 'user@example.com', problem: null });

    expect(await auth.accessToken()).toBe('a1');
    now += 2 * 3600 * 1000; // hours later, no browser around
    expect(await auth.accessToken()).toBe('a2');
  });

  it('refuses a callback it did not start, a reused state and a stale one', async () => {
    let now = 0;
    const auth = new GoogleAuth(
      CLIENT,
      memoryStore(),
      fakeGoogle(() => json({})),
      () => now,
    );
    await expect(auth.finish(new URLSearchParams({ state: 'forged', code: 'c' }))).rejects.toMatchObject({
      code: 'badState',
    });
    const state = new URL(auth.start(REDIRECT)).searchParams.get('state')!;
    await expect(auth.finish(new URLSearchParams({ state, error: 'access_denied' }))).rejects.toMatchObject({
      code: 'denied',
    });
    await expect(auth.finish(new URLSearchParams({ state, code: 'c' }))).rejects.toMatchObject({ code: 'badState' });
    const late = new URL(auth.start(REDIRECT)).searchParams.get('state')!;
    now += PENDING_TTL_MS + 1;
    await expect(auth.finish(new URLSearchParams({ state: late, code: 'c' }))).rejects.toMatchObject({
      code: 'badState',
    });
  });

  it('forgets a revoked or expired grant and says so', async () => {
    const store = memoryStore({ refreshToken: 'r', email: null, connectedAt: '' });
    const auth = new GoogleAuth(
      CLIENT,
      store,
      fakeGoogle(() => json({ error: 'invalid_grant' }, 400)),
    );
    await auth.load();
    await expect(auth.accessToken()).rejects.toBeInstanceOf(GoogleAuthError);
    expect(store.grant).toBeNull();
    expect(auth.status()).toMatchObject({ connected: false, problem: 'revoked' });
  });

  it('keeps the grant on a network error', async () => {
    const store = memoryStore({ refreshToken: 'r', email: null, connectedAt: '' });
    const auth = new GoogleAuth(
      CLIENT,
      store,
      fakeGoogle(() => json({ error: 'temporarily_unavailable' }, 503)),
    );
    await auth.load();
    await expect(auth.accessToken()).rejects.toThrow();
    expect(auth.connected).toBe(true);
  });

  it('revokes and forgets on disconnect', async () => {
    const store = memoryStore({ refreshToken: 'r', email: null, connectedAt: '' });
    const fetchFn = fakeGoogle(() => json({}));
    const auth = new GoogleAuth(CLIENT, store, fetchFn);
    await auth.load();
    await auth.disconnect();
    expect(store.grant).toBeNull();
    expect(String(fetchFn.mock.calls[0][0])).toContain('/revoke');
  });

  it('is off without a client', () => {
    const auth = new GoogleAuth({ clientId: '', clientSecret: '' }, memoryStore());
    expect(auth.status().configured).toBe(false);
    expect(() => auth.start(REDIRECT)).toThrow(GoogleAuthError);
  });

  it('routes the sign-in endpoints and lands on a page in one language', () => {
    expect(matchRoute('/api/v1/google')).toEqual({ name: 'google' });
    expect(matchRoute('/api/v1/google/start')).toEqual({ name: 'googleStart' });
    expect(matchRoute('/api/v1/google/callback')).toEqual({ name: 'googleCallback' });
    expect(callbackHtml('es', true)).toContain('Ya puedes cerrar');
    expect(callbackHtml('es', true)).not.toContain('You can close');
    expect(callbackHtml('en', false)).toContain('Try again');
  });
});

const capture = (roomId: string, modifiedTime: string): DriveCapture =>
  ({ id: `f-${roomId}`, name: `capture-${roomId}.zip`, roomId, modifiedTime, parents: ['p'] }) as DriveCapture;

function fakeHost(captures: DriveCapture[], models: DriveModel[] = []) {
  const saved: { name: string; roomId: string }[] = [];
  let failures: string[] = [];
  let uploadFails = false;
  const drive: DriveApi = {
    listCaptures: async () => captures,
    listModels: async () => models,
    download: async () => new Blob([new Uint8Array([1, 2])]),
    saveModel: async (file, c) => {
      if (uploadFails) throw new Error('offline');
      saved.push({ name: file.name, roomId: c.roomId });
      return 'm';
    },
  };
  let jobs = 0;
  const host: SyncHost & { busyNow: boolean } = {
    busyNow: false,
    connected: () => true,
    drive: () => drive,
    busy() {
      return this.busyNow;
    },
    enqueue: async () => `job-${++jobs}`,
    readModel: async () => new Uint8Array([9]),
    loadFailures: async () => failures,
    saveFailures: async (keys) => {
      failures = keys;
    },
  };
  return {
    host,
    saved,
    failures: () => failures,
    setUploadFails: (v: boolean) => (uploadFails = v),
  };
}

describe('automatic Drive processing in the engine', () => {
  it('processes the oldest capture without a model and saves the model next to it', async () => {
    const { host, saved } = fakeHost([capture('b', '2026-12-02'), capture('a', '2026-12-01')]);
    const sync = new DriveSync(host);
    expect((await sync.tick())?.roomId).toBe('a');
    expect(await sync.tick()).toBeNull(); // one at a time
    await sync.finished({ id: 'job-1', status: 'done' });
    expect(saved).toEqual([{ name: 'capture-a.glb', roomId: 'a' }]);
  });

  it('waits while the engine is busy with other work', async () => {
    const { host } = fakeHost([capture('a', '1')]);
    host.busyNow = true;
    expect(await new DriveSync(host).tick()).toBeNull();
  });

  it('does not retry a capture that failed, but does retry a cancelled one', async () => {
    const { host, failures } = fakeHost([capture('a', '1')]);
    const sync = new DriveSync(host);
    await sync.tick();
    await sync.finished({ id: 'job-1', status: 'cancelled' });
    expect(failures()).toEqual([]);
    await sync.tick();
    await sync.finished({ id: 'job-2', status: 'failed' });
    expect(failures()).toEqual(['f-a@1']);
    expect(await sync.tick()).toBeNull();
  });

  it('uploads a finished model later when Drive is unreachable, without processing again', async () => {
    const { host, saved, setUploadFails } = fakeHost([capture('a', '1')]);
    const sync = new DriveSync(host);
    await sync.tick();
    setUploadFails(true);
    await expect(sync.finished({ id: 'job-1', status: 'done' })).rejects.toThrow('offline');
    setUploadFails(false);
    host.busyNow = true; // even while busy, the pending upload goes out
    await sync.tick();
    expect(saved).toHaveLength(1);
  });

  it('ignores jobs it did not start', async () => {
    const { host, saved } = fakeHost([]);
    await new DriveSync(host).finished({ id: 'other', status: 'done' });
    expect(saved).toEqual([]);
  });
});

describe('the engine page', () => {
  it('is served at the root, in one language, with its texts as inert JSON', () => {
    expect(matchRoute('/')).toEqual({ name: 'page' });
    expect(matchRoute('/page.js')).toEqual({ name: 'pageScript' });
    expect(matchRoute('/page.css')).toEqual({ name: 'pageStyle' });
    const es = pageHtml('es');
    expect(es).toContain('<html lang="es">');
    expect(es).toContain('Conectar el motor a Google');
    expect(es).not.toMatch(/Connect the engine|Engine page/);
    expect(es).toMatch(/<script type="application\/json" id="texts">/);
    expect(es).not.toMatch(/<script>(?!<)/); // no inline executable script
    expect(PAGE_HEADERS['Content-Security-Policy']).toContain("script-src 'self'");
    expect(PAGE_HEADERS['Content-Security-Policy']).toContain("frame-ancestors 'none'");
  });

  it('lets the page call the API from the engine origin only', () => {
    expect(checkRequest('POST', '127.0.0.1:47613', 'http://127.0.0.1:47613', 47613).ok).toBe(true);
    expect(checkRequest('POST', '127.0.0.1:47613', 'http://localhost:47613', 47613).ok).toBe(true);
    expect(checkRequest('POST', '127.0.0.1:47613', 'http://127.0.0.1:8080', 47613).ok).toBe(false);
    expect(checkRequest('POST', '127.0.0.1:47613', 'https://evil.example', 47613).ok).toBe(false);
    expect(isEngineOrigin('http://127.0.0.1:47613', 47613)).toBe(true);
  });
});

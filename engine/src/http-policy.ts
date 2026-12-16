/**
 * Who may talk to the engine's local HTTP API, and with which headers. Pure.
 *
 * The engine listens on 127.0.0.1 only. Any web page could still try to reach it from the
 * user's browser, so requests are refused unless they come from the app's own origins, and the
 * Host header must be a loopback name (blocks DNS-rebinding attacks).
 */

export const DEFAULT_PORT = 47613;

/**
 * The deployed app plus local development servers. Preview builds (`<branch>.room-scanner.pages.dev`)
 * are not trusted: anyone who can open a pull request could get one built.
 */
export const DEFAULT_ORIGINS = [
  /^https:\/\/room-scanner\.pages\.dev$/,
  /^http:\/\/(localhost|127\.0\.0\.1):(5173|4173)$/,
];

export function isAllowedOrigin(origin: string | undefined, extra: readonly string[] = [], port?: number): boolean {
  if (!origin) return false;
  if (port !== undefined && isEngineOrigin(origin, port)) return true;
  return extra.includes(origin) || DEFAULT_ORIGINS.some((re) => re.test(origin));
}

/** The engine's own page (`page.ts`), served from the engine's address. */
export function isEngineOrigin(origin: string, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

export function isAllowedHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

export interface Verdict {
  ok: boolean;
  status?: number;
  headers: Record<string, string>;
}

/**
 * Decides whether to serve a request. Browser requests carry an Origin header; requests
 * without one (curl, scripts on this PC) may only read (GET), never start or delete jobs.
 */
export function checkRequest(
  method: string,
  host: string | undefined,
  origin: string | undefined,
  port: number,
  extraOrigins: readonly string[] = [],
): Verdict {
  if (!isAllowedHost(host, port)) return { ok: false, status: 421, headers: {} };
  if (origin === undefined) {
    return method === 'GET' ? { ok: true, headers: {} } : { ok: false, status: 403, headers: {} };
  }
  if (!isAllowedOrigin(origin, extraOrigins, port)) return { ok: false, status: 403, headers: {} };
  return {
    ok: true,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
      // Older Chrome versions (Private Network Access); harmless for newer ones.
      'Access-Control-Allow-Private-Network': 'true',
      Vary: 'Origin',
    },
  };
}

export type ApiRoute =
  | { name: 'health' }
  | { name: 'jobs' }
  | { name: 'job'; id: string }
  | { name: 'model'; id: string }
  | { name: 'google' }
  | { name: 'googleStart' }
  | { name: 'googleCallback' }
  | { name: 'page' }
  | { name: 'pageScript' }
  | { name: 'pageStyle' }
  | { name: 'notFound' };

const JOB_ID = /^[a-z0-9-]{8,64}$/;

export function matchRoute(pathname: string): ApiRoute {
  if (pathname === '/') return { name: 'page' };
  if (pathname === '/page.js') return { name: 'pageScript' };
  if (pathname === '/page.css') return { name: 'pageStyle' };
  const parts = pathname.replace(/\/+$/, '').split('/').slice(1);
  if (parts[0] !== 'api' || parts[1] !== 'v1') return { name: 'notFound' };
  if (parts.length === 3 && parts[2] === 'health') return { name: 'health' };
  if (parts.length === 3 && parts[2] === 'jobs') return { name: 'jobs' };
  if (parts[2] === 'google') {
    if (parts.length === 3) return { name: 'google' };
    if (parts.length === 4 && parts[3] === 'start') return { name: 'googleStart' };
    if (parts.length === 4 && parts[3] === 'callback') return { name: 'googleCallback' };
  }
  if (parts[2] === 'jobs' && JOB_ID.test(parts[3] ?? '')) {
    if (parts.length === 4) return { name: 'job', id: parts[3] };
    if (parts.length === 5 && parts[4] === 'model.glb') return { name: 'model', id: parts[3] };
  }
  return { name: 'notFound' };
}

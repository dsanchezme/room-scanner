import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { readCaptureInfo } from './archive';
import type { EngineConfig } from './config';
import { newJob, type JobQueue } from './jobs';
import { ManifestError } from './manifest';
import { GoogleAuthError, type GoogleAuth, type GoogleStatus } from './google-oauth';
import { checkRequest, matchRoute } from './http-policy';
import type { FileJobStore } from './store';
import { ENGINE_VERSION } from './version';

/**
 * The local HTTP API the app uses (only on 127.0.0.1):
 *
 *   GET    /api/v1/health               engine version, GPU, tools installed, busy
 *   GET    /api/v1/jobs                 all jobs, newest first
 *   POST   /api/v1/jobs                 body: a capture .zip → the new job (201)
 *   GET    /api/v1/jobs/<id>            one job's state and progress
 *   DELETE /api/v1/jobs/<id>            cancel a job, or remove a finished one
 *   GET    /api/v1/jobs/<id>/model.glb  the result, once the job is done
 *   GET    /api/v1/google               the engine's own Google sign-in: configured, connected
 *   POST   /api/v1/google/start         begins a sign-in → { url } for the app to open
 *   GET    /api/v1/google/callback      where Google sends the browser back (loopback redirect)
 *   DELETE /api/v1/google               signs the engine out of Google
 */

/** Largest capture accepted over HTTP. */
export const MAX_UPLOAD_BYTES = 4 * 1024 ** 3;

export interface ServerContext {
  config: EngineConfig;
  queue: JobQueue;
  store: FileJobStore;
  gpuName: string | null;
  google: GoogleAuth;
  /** Automatic Drive processing: its last error, and a nudge to look in Drive right away. */
  sync: { lastError(): string | null; kick(): void };
  /** Called after the engine connects to or disconnects from Google, to tell the user. */
  onGoogleChange?(): void;
}

export interface EngineGoogleStatus extends GoogleStatus {
  /** Last error of automatic Drive processing (e.g. offline), if the last look failed. */
  syncError: string | null;
}

export interface Health {
  app: 'room-scanner-engine';
  version: string;
  gpu: string | null;
  tools: { colmap: boolean; openmvs: boolean };
  busy: boolean;
  google: EngineGoogleStatus;
  /** Names (not paths) of the inbox and models folders, which depend on the setup's language. */
  folders: { inbox: string; models: string };
}

/** Last part of a Windows or POSIX path. */
const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export const googleStatus = ({ google, sync }: ServerContext): EngineGoogleStatus => ({
  ...google.status(),
  syncError: google.connected ? sync.lastError() : null,
});

export function health(ctx: ServerContext): Health {
  const { config, queue, gpuName } = ctx;
  const exe = process.platform === 'win32' ? '.exe' : '';
  return {
    app: 'room-scanner-engine',
    version: ENGINE_VERSION,
    gpu: gpuName,
    tools: {
      colmap: existsSync(config.colmap),
      openmvs: existsSync(join(config.openmvs, `DensifyPointCloud${exe}`)),
    },
    busy: queue.busy,
    google: googleStatus(ctx),
    folders: { inbox: lastPart(config.inboxDir), models: lastPart(config.modelsDir) },
  };
}

/** The page Google's sign-in lands on, in the user's tab. Plain and bilingual (es / en). */
export function callbackPage(ok: boolean): string {
  const [es, en] = ok
    ? [
        'Listo: el motor de Room Scanner quedó conectado a Google Drive. Ya puedes cerrar esta pestaña.',
        'Done: the Room Scanner engine is connected to Google Drive. You can close this tab.',
      ]
    : [
        'No se pudo conectar el motor a Google. Vuelve a la app e inténtalo de nuevo.',
        'The engine could not connect to Google. Go back to the app and try again.',
      ];
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Room Scanner</title></head><body style="font-family:system-ui,sans-serif;background:#0f1115;color:#e8eaed;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.3rem">Room Scanner</h1><p>${es}</p><p lang="en" style="color:#9aa0a6">${en}</p></body></html>`;
}

/** Where Google sends the browser back after the engine's sign-in. */
export const redirectUri = (port: number) => `http://127.0.0.1:${port}/api/v1/google/callback`;

function send(res: ServerResponse, status: number, headers: Record<string, string>, body?: unknown) {
  res.writeHead(status, { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

export function startServer(ctx: ServerContext): Promise<Server> {
  const server = createServer((req, res) => {
    handle(ctx, req, res).catch((error: unknown) => {
      console.error('Request failed', error);
      if (!res.headersSent) send(res, 500, {}, { error: 'internal' });
      else res.destroy();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(ctx.config.port, '127.0.0.1', () => resolve(server));
  });
}

async function handle(ctx: ServerContext, req: IncomingMessage, res: ServerResponse) {
  const method = req.method ?? 'GET';
  const verdict = checkRequest(method, req.headers.host, req.headers.origin, ctx.config.port, ctx.config.origins);
  if (!verdict.ok) return send(res, verdict.status ?? 403, {}, { error: 'forbidden' });
  const headers = verdict.headers;
  if (method === 'OPTIONS') return send(res, 204, headers);

  const route = matchRoute(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
  switch (route.name) {
    case 'health':
      if (method !== 'GET') break;
      return send(res, 200, headers, health(ctx));
    case 'jobs':
      if (method === 'GET') return send(res, 200, headers, ctx.queue.list());
      if (method === 'POST') return createJob(ctx, req, res, headers);
      break;
    case 'job': {
      const job = ctx.queue.get(route.id);
      if (!job) return send(res, 404, headers, { error: 'notFound' });
      if (method === 'GET') return send(res, 200, headers, job);
      if (method === 'DELETE') {
        await ctx.queue.cancel(route.id);
        return send(res, 204, headers);
      }
      break;
    }
    case 'model': {
      const job = ctx.queue.get(route.id);
      const path = ctx.store.modelPath(route.id);
      if (method !== 'GET') break;
      if (job?.status !== 'done' || !existsSync(path)) return send(res, 404, headers, { error: 'notFound' });
      const { size } = await stat(path);
      res.writeHead(200, { ...headers, 'Content-Type': 'model/gltf-binary', 'Content-Length': String(size) });
      await pipeline(createReadStream(path), res);
      return;
    }
    case 'google':
      if (method === 'GET') return send(res, 200, headers, googleStatus(ctx));
      if (method === 'DELETE') {
        await ctx.google.disconnect();
        ctx.onGoogleChange?.();
        return send(res, 204, headers);
      }
      break;
    case 'googleStart':
      if (method !== 'POST') break;
      if (!ctx.google.configured) return send(res, 409, headers, { error: 'notConfigured' });
      return send(res, 200, headers, { url: ctx.google.start(redirectUri(ctx.config.port)) });
    case 'googleCallback': {
      if (method !== 'GET') break;
      let ok = true;
      try {
        await ctx.google.finish(new URL(req.url ?? '/', 'http://127.0.0.1').searchParams);
        ctx.sync.kick();
        ctx.onGoogleChange?.();
      } catch (error) {
        ok = false;
        if (!(error instanceof GoogleAuthError) || error.code !== 'denied')
          console.error('Google sign-in failed', error);
      }
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(callbackPage(ok));
      return;
    }
    default:
      return send(res, 404, headers, { error: 'notFound' });
  }
  return send(res, 405, headers, { error: 'methodNotAllowed' });
}

async function createJob(
  ctx: ServerContext,
  req: IncomingMessage,
  res: ServerResponse,
  headers: Record<string, string>,
) {
  const declared = Number(req.headers['content-length'] ?? NaN);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) return send(res, 413, headers, { error: 'tooLarge' });
  const id = randomUUID();
  const dir = ctx.store.dir(id);
  await mkdir(dir, { recursive: true });
  const zipPath = join(dir, 'capture.zip');
  let received = 0;
  req.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received > MAX_UPLOAD_BYTES) req.destroy(new Error('Upload too large'));
  });
  try {
    await pipeline(req, createWriteStream(zipPath));
    const capture = readCaptureInfo(await readFile(zipPath));
    const job = newJob({ id, roomId: capture.roomId, roomName: capture.roomName, source: 'app', archive: '' });
    await ctx.queue.add(job);
    return send(res, 201, headers, job);
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    if (error instanceof ManifestError) return send(res, 400, headers, { error: 'badArchive', detail: error.message });
    if (received > MAX_UPLOAD_BYTES) return send(res, 413, headers, { error: 'tooLarge' });
    throw error;
  }
}

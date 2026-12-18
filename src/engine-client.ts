/**
 * Client for the PC engine's local API (`engine/src/server.ts`), used when the app runs in a
 * browser on the same PC as the engine. `fetch` is injected for tests.
 *
 * Chrome asks the user once before a public site may reach a program on this computer
 * ("Local Network Access"); the request must declare `targetAddressSpace: 'loopback'`, which
 * also lets an https page call the engine's plain http address. The app only contacts the
 * engine after the user chooses to (or once they have before), so phones never see that prompt.
 */

export const ENGINE_PORT = 47613;
export const ENGINE_URL = `http://127.0.0.1:${ENGINE_PORT}/api/v1`;
/**
 * The Windows setup, from the latest GitHub release (built and published by
 * `.github/workflows/engine-setup.yml`).
 */
export const ENGINE_DOWNLOAD =
  'https://github.com/dsanchezme/room-scanner/releases/latest/download/RoomScannerEngineSetup.exe';
/** What the engine and its setup do, with checksums: for users and their IT teams. */
export const ENGINE_ABOUT = 'engine.html';

export interface EngineHealth {
  app: 'room-scanner-engine';
  version: string;
  gpu: string | null;
  tools: { colmap: boolean; openmvs: boolean };
  busy: boolean;
  /** The engine's own Google sign-in (engines before 0.2 have none). */
  google?: EngineGoogle;
  /** Names of its inbox and models folders, in the setup's language (engines before 0.4 do not say). */
  folders?: { inbox: string; models: string };
}

/**
 * Names of the engine's inbox and models folders in Documents\Room Scanner. Engines before 0.4
 * do not report them: they always used the English names.
 */
export function engineFolders(health: Pick<EngineHealth, 'folders'>): { inbox: string; models: string } {
  return health.folders ?? { inbox: 'Inbox', models: 'Models' };
}

/** Whether the engine can process Drive captures on its own, with no browser open. */
export interface EngineGoogle {
  /** The engine was built with an OAuth client; false hides the option. */
  configured: boolean;
  connected: boolean;
  email: string | null;
  /** `revoked` when Google refused its authorization (the user must connect again). */
  problem: string | null;
  /** Last error of its automatic Drive processing, e.g. while offline (English, for the engine log only). */
  syncError: string | null;
}

export type EngineJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface EngineJob {
  id: string;
  roomId: string;
  roomName: string;
  status: EngineJobStatus;
  phase: string | null;
  progress: number;
  error: string | null;
  detail: string;
  gpu: boolean;
}

export class EngineError extends Error {
  constructor(
    message: string,
    /** HTTP status, or 0 when the engine could not be reached at all. */
    readonly status: number,
    /** Error code from the engine (e.g. `badArchive`), if it sent one. */
    readonly code = '',
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

export type FetchFn = typeof fetch;

/** Phases of a job in the order they run, for the progress text. */
export const ENGINE_PHASES = [
  'prepare',
  'features',
  'matches',
  'mapper',
  'triangulate',
  'adjust',
  'align',
  'undistort',
  'model',
  'import',
  'densify',
  'mesh',
  'texture',
  'analyze',
] as const;

export const isEngineJobFinished = (job: Pick<EngineJob, 'status'>) =>
  job.status === 'done' || job.status === 'failed' || job.status === 'cancelled';

export class EngineClient {
  constructor(
    private readonly fetchFn: FetchFn = (...args) => fetch(...args),
    private readonly base = ENGINE_URL,
  ) {}

  private async request(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}${path}`, {
        ...init,
        // Chrome's Local Network Access: declare that the target is this computer.
        ...({ targetAddressSpace: 'loopback' } as RequestInit),
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      });
    } catch (error) {
      throw new EngineError(`Engine not reachable: ${(error as Error).message}`, 0);
    }
    if (!res.ok) {
      let code = '';
      try {
        code = String(((await res.json()) as { error?: unknown }).error ?? '');
      } catch {
        // No JSON body.
      }
      throw new EngineError(`Engine request failed (${res.status})`, res.status, code);
    }
    return res;
  }

  /**
   * The engine's state, or throws EngineError(status 0) if it is not running on this PC. The
   * short default timeout is for background checks; when the user clicks "Connect", pass a long
   * one, because the request waits while Chrome asks for Local Network Access permission.
   */
  async health(timeoutMs = 3000): Promise<EngineHealth> {
    const body = (await (await this.request('/health', {}, timeoutMs)).json()) as EngineHealth;
    if (body.app !== 'room-scanner-engine') throw new EngineError('Not a Room Scanner engine', 0);
    return body;
  }

  async submit(capture: Blob): Promise<EngineJob> {
    const res = await this.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip' },
      body: capture,
    });
    return (await res.json()) as EngineJob;
  }

  async job(id: string): Promise<EngineJob> {
    return (await (await this.request(`/jobs/${encodeURIComponent(id)}`)).json()) as EngineJob;
  }

  async jobs(): Promise<EngineJob[]> {
    return (await (await this.request('/jobs')).json()) as EngineJob[];
  }

  async model(id: string): Promise<Blob> {
    return (await this.request(`/jobs/${encodeURIComponent(id)}/model.glb`)).blob();
  }

  /** Begins the engine's Google sign-in: the URL to open in a new tab. */
  async googleStart(): Promise<string> {
    return ((await (await this.request('/google/start', { method: 'POST' })).json()) as { url: string }).url;
  }

  async googleDisconnect(): Promise<void> {
    await this.request('/google', { method: 'DELETE' });
  }

  async cancel(id: string): Promise<void> {
    await this.request(`/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  /**
   * Polls a job until it ends, reporting each state. Resolves with the final state; a network
   * error while polling (the engine restarting) is retried a few times before giving up.
   */
  async waitFor(
    id: string,
    onUpdate: (job: EngineJob) => void,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    intervalMs = 3000,
  ): Promise<EngineJob> {
    let misses = 0;
    for (;;) {
      try {
        const job = await this.job(id);
        misses = 0;
        onUpdate(job);
        if (isEngineJobFinished(job)) return job;
      } catch (error) {
        if (!(error instanceof EngineError) || error.status !== 0 || ++misses > 5) throw error;
      }
      await sleep(intervalMs);
    }
  }
}

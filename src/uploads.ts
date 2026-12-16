/**
 * Uploads that outlive the screen that started them.
 *
 * A Drive upload of a space can take minutes. It runs in the page, not in the view, so it keeps
 * going when the user moves to another screen; this module is where its state lives, so any
 * screen can show it, a second upload of the same space is refused while one runs, and the
 * app can wait for uploads to end before it reloads to update itself. Pure: no DOM, no Drive.
 * The work itself is injected as a `run` function that reports progress.
 */

export type UploadPhase = 'preparing' | 'uploading' | 'done' | 'failed';

export interface UploadState {
  roomId: string;
  /** The space's name when the upload started, for status text on other screens. */
  name: string;
  phase: UploadPhase;
  /** 0–100, whole numbers; only meaningful while uploading. */
  percent: number;
}

export interface UploadReporter {
  /** Packing finished: bytes start to flow. */
  progress(sentBytes: number, totalBytes: number): void;
}

export type UploadRun = (report: UploadReporter) => Promise<void>;
export type UploadListener = (state: UploadState) => void;

/** Percent of bytes sent, floored, so 100 % is shown only when everything has been sent. */
export function percentOf(sentBytes: number, totalBytes: number): number {
  if (totalBytes <= 0) return sentBytes > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, Math.floor((sentBytes / totalBytes) * 100)));
}

export function isActive(state: UploadState | undefined): boolean {
  return state?.phase === 'preparing' || state?.phase === 'uploading';
}

export class UploadTracker {
  private readonly states = new Map<string, UploadState>();
  private readonly listeners = new Set<UploadListener>();
  private idleWaiters: (() => void)[] = [];

  /** The latest state for a space: running, or how its last upload ended in this session. */
  get(roomId: string): UploadState | undefined {
    return this.states.get(roomId);
  }

  /** Uploads still running, oldest first. */
  active(): UploadState[] {
    return [...this.states.values()].filter(isActive);
  }

  /** Calls `listener` on every change of any upload. Returns a function that stops it. */
  subscribe(listener: UploadListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Starts an upload, or returns `false` at once if one is already running for the space.
   * The returned promise resolves to true when the upload succeeds, false if it fails.
   * Errors from `run` are caught and turned into the `failed` phase, never thrown.
   */
  start(roomId: string, name: string, run: UploadRun): Promise<boolean> | false {
    if (isActive(this.states.get(roomId))) return false;
    this.set({ roomId, name, phase: 'preparing', percent: 0 });
    const report: UploadReporter = {
      progress: (sent, total) => {
        const current = this.states.get(roomId);
        if (!isActive(current)) return;
        const percent = percentOf(sent, total);
        if (current!.phase === 'uploading' && current!.percent === percent) return;
        this.set({ ...current!, phase: 'uploading', percent });
      },
    };
    return run(report).then(
      () => this.finish(roomId, 'done'),
      (error: unknown) => {
        console.error('Upload failed', error);
        return this.finish(roomId, 'failed');
      },
    );
  }

  /** Resolves once no upload is running (at once if none is). */
  whenIdle(): Promise<void> {
    if (!this.active().length) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private finish(roomId: string, phase: 'done' | 'failed'): boolean {
    const current = this.states.get(roomId)!;
    this.set({ ...current, phase, percent: phase === 'done' ? 100 : current.percent });
    if (!this.active().length) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      waiters.forEach((resolve) => resolve());
    }
    return phase === 'done';
  }

  private set(state: UploadState) {
    this.states.set(state.roomId, state);
    this.listeners.forEach((listener) => listener(state));
  }
}

/** The app's one tracker. Tests create their own. */
export const uploads = new UploadTracker();

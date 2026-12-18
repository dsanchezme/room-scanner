import type { DriveCapture, DriveModel } from './drive';

/**
 * Processing on a PC, the app's side: which captures still need a model, and the state of each
 * processing run so every screen can show it. Pure: Drive, the engine and the database are
 * driven by `views/pc-runner.ts`.
 *
 * A run goes: download the capture from Drive (skipped when it is on this device) → send it to
 * the engine → the engine processes it → fetch the model → save it here and to Drive.
 */

export type PcPhase = 'download' | 'send' | 'process' | 'save' | 'done' | 'failed';

export interface PcRun {
  roomId: string;
  name: string;
  phase: PcPhase;
  /** 0–1 within the whole run. */
  progress: number;
  /** Engine phase while processing (e.g. `densify`), for the detail text. */
  enginePhase: string | null;
  /** Engine or app error code when failed. */
  error: string | null;
}

/** Key of one upload of a capture: a re-upload (new modified time) is a new key. */
export const captureKey = (c: Pick<DriveCapture, 'id' | 'modifiedTime'>) => `${c.id}@${c.modifiedTime}`;

/**
 * Captures in Drive without an up-to-date model, oldest first. A model is up to date when it
 * was made from the capture's latest upload. Captures in `skip` (failed before) are left out,
 * so automatic mode does not retry a broken capture forever.
 */
export function capturesToProcess(
  captures: readonly DriveCapture[],
  models: readonly DriveModel[],
  skip: ReadonlySet<string> = new Set(),
): DriveCapture[] {
  const latest = new Map<string, DriveCapture>();
  for (const c of captures) {
    const seen = latest.get(c.roomId);
    if (!seen || c.modifiedTime > seen.modifiedTime) latest.set(c.roomId, c);
  }
  const modelOf = new Map(models.map((m) => [m.roomId, m]));
  return [...latest.values()]
    .filter((c) => modelOf.get(c.roomId)?.captureModifiedTime !== c.modifiedTime && !skip.has(captureKey(c)))
    .sort((a, b) => a.modifiedTime.localeCompare(b.modifiedTime));
}

/** Overall progress of a run: downloading and sending are quick, processing is most of it. */
export function runProgress(phase: PcPhase, fraction: number): number {
  const spans: Record<PcPhase, [number, number]> = {
    download: [0, 0.05],
    send: [0.05, 0.1],
    process: [0.1, 0.95],
    save: [0.95, 1],
    done: [1, 1],
    failed: [0, 0],
  };
  const [from, to] = spans[phase];
  return from + (to - from) * Math.min(1, Math.max(0, fraction));
}

export const isRunActive = (run: PcRun | undefined) => !!run && run.phase !== 'done' && run.phase !== 'failed';

export type RunListener = (run: PcRun) => void;

/** Runs in this page, by space. One at a time is enough: the engine works on one job anyway. */
export class PcRunTracker {
  private readonly runs = new Map<string, PcRun>();
  private readonly listeners = new Set<RunListener>();

  /** `progressOf` turns a phase and its own progress into the run's (phone runs differ). */
  constructor(private readonly progressOf: (phase: PcPhase, fraction: number) => number = runProgress) {}

  get(roomId: string): PcRun | undefined {
    return this.runs.get(roomId);
  }

  all(): PcRun[] {
    return [...this.runs.values()];
  }

  active(): PcRun[] {
    return this.all().filter(isRunActive);
  }

  subscribe(listener: RunListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts tracking a run; false if one for the space is already active. */
  begin(roomId: string, name: string): boolean {
    if (isRunActive(this.runs.get(roomId))) return false;
    this.set({ roomId, name, phase: 'download', progress: 0, enginePhase: null, error: null });
    return true;
  }

  update(roomId: string, phase: PcPhase, fraction = 0, enginePhase: string | null = null) {
    const run = this.runs.get(roomId);
    if (!run || !isRunActive(run)) return;
    this.set({ ...run, phase, progress: this.progressOf(phase, fraction), enginePhase });
  }

  fail(roomId: string, error: string) {
    const run = this.runs.get(roomId);
    if (!run) return;
    this.set({ ...run, phase: 'failed', error });
  }

  finish(roomId: string) {
    const run = this.runs.get(roomId);
    if (!run) return;
    this.set({ ...run, phase: 'done', progress: 1, enginePhase: null });
  }

  /** Forgets a space's run that is over (its capture is being redone). */
  forget(roomId: string) {
    if (!isRunActive(this.runs.get(roomId))) this.runs.delete(roomId);
  }

  private set(run: PcRun) {
    this.runs.set(run.roomId, run);
    this.listeners.forEach((listener) => listener(run));
  }
}

/** The app's one tracker. Tests create their own. */
export const pcRuns = new PcRunTracker();

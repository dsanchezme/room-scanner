import type { StepId } from './pipeline';

/**
 * Processing jobs and the queue that runs them one at a time (a 6 GB GPU fits one room at a
 * time, and one job keeps the PC usable). The queue logic is pure; storage and the work itself
 * are injected, so it is tested with an in-memory store and fake work.
 */

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type JobPhase = 'prepare' | StepId | 'analyze';

/** Why a job failed (the app shows a translated text for each). */
export const ERROR_CODES = [
  'badArchive',
  'toolMissing',
  'toolFailed',
  'reconstructionFailed',
  'interrupted',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface JobState {
  id: string;
  roomId: string;
  roomName: string;
  /** `app`: sent by the app; `inbox`: a .zip found in the inbox folder. */
  source: 'app' | 'inbox' | 'drive';
  /** File name of the archive, for inbox jobs. */
  archive: string;
  createdAt: string;
  updatedAt: string;
  status: JobStatus;
  phase: JobPhase | null;
  /** 0–1 over the whole job. */
  progress: number;
  error: ErrorCode | null;
  /** Technical detail for the log (English), e.g. the failing tool's last lines. */
  detail: string;
  gpu: boolean;
}

export class JobError extends Error {
  constructor(
    readonly code: ErrorCode,
    detail: string,
  ) {
    super(detail);
    this.name = 'JobError';
  }
}

export interface JobStore {
  list(): Promise<JobState[]>;
  save(job: JobState): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface Reporter {
  update(patch: Partial<Pick<JobState, 'phase' | 'progress' | 'gpu'>>): void;
}

export type Work = (job: JobState, signal: AbortSignal, report: Reporter) => Promise<void>;

export function newJob(
  fields: Pick<JobState, 'id' | 'roomId' | 'roomName' | 'source' | 'archive'>,
  now = new Date(),
): JobState {
  const at = now.toISOString();
  return {
    ...fields,
    createdAt: at,
    updatedAt: at,
    status: 'queued',
    phase: null,
    progress: 0,
    error: null,
    detail: '',
    gpu: false,
  };
}

export const isFinished = (job: JobState) =>
  job.status === 'done' || job.status === 'failed' || job.status === 'cancelled';

export class JobQueue {
  private jobs = new Map<string, JobState>();
  private running: { id: string; controller: AbortController } | null = null;
  private idle: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: JobStore,
    private readonly work: Work,
    private readonly now: () => Date = () => new Date(),
    /** Called once when a job ends (done, failed or cancelled). */
    private readonly onFinish: (job: JobState) => void = () => {},
  ) {}

  /** Loads saved jobs. Jobs that were running when the engine stopped are marked interrupted. */
  async load(): Promise<void> {
    for (const job of await this.store.list()) {
      if (job.status === 'running') {
        Object.assign(job, { status: 'failed', error: 'interrupted', detail: 'The engine stopped during the job' });
        await this.store.save(job);
      }
      this.jobs.set(job.id, job);
    }
    this.kick();
  }

  list(): JobState[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): JobState | undefined {
    return this.jobs.get(id);
  }

  get busy(): boolean {
    return this.running !== null || this.list().some((j) => j.status === 'queued');
  }

  async add(job: JobState): Promise<void> {
    this.jobs.set(job.id, job);
    await this.store.save(job);
    this.kick();
  }

  /** Cancels a queued or running job; removes a finished one. */
  async cancel(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (isFinished(job)) {
      this.jobs.delete(id);
      await this.store.remove(id);
      return true;
    }
    if (this.running?.id === id) this.running.controller.abort();
    await this.patch(job, { status: 'cancelled' });
    return true;
  }

  /** Resolves when the queue has nothing left to run (for tests and shutdown). */
  async drain(): Promise<void> {
    while (this.running || this.next()) await this.idle;
  }

  private next(): JobState | undefined {
    return [...this.jobs.values()]
      .filter((j) => j.status === 'queued')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  }

  private kick() {
    if (this.running) return;
    const job = this.next();
    if (!job) return;
    const controller = new AbortController();
    this.running = { id: job.id, controller };
    this.idle = this.run(job, controller).finally(() => {
      this.running = null;
      try {
        this.onFinish(job);
      } catch (error) {
        console.error('Job listener failed', error);
      }
      this.kick();
    });
  }

  private async run(job: JobState, controller: AbortController) {
    await this.patch(job, { status: 'running', phase: 'prepare', progress: 0 });
    let pending = Promise.resolve();
    const reporter: Reporter = {
      update: (patch) => {
        if (job.status !== 'running') return;
        pending = pending.then(() => this.patch(job, patch));
      },
    };
    try {
      await this.work(job, controller.signal, reporter);
      await pending;
      if (job.status === 'running') await this.patch(job, { status: 'done', progress: 1, phase: null });
    } catch (error) {
      await pending;
      if (job.status !== 'running') return; // cancelled meanwhile
      const code = error instanceof JobError ? error.code : 'internal';
      const detail = error instanceof Error ? error.message : String(error);
      await this.patch(job, { status: 'failed', error: code, detail: detail.slice(-2000) });
    }
  }

  private async patch(job: JobState, patch: Partial<JobState>) {
    Object.assign(job, patch, { updatedAt: this.now().toISOString() });
    await this.store.save(job);
  }
}

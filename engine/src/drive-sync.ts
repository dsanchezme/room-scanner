import { MODEL_MIME, type DriveCapture, type DriveModel } from '../../src/drive';
import { captureKey, capturesToProcess } from '../../src/pc-queue';
import type { JobState } from './jobs';

/**
 * Automatic processing of Drive captures by the engine itself, with its own Google sign-in
 * (`google-oauth.ts`), so it runs whenever the PC is on, with or without the app open. Every
 * few minutes: list the captures and models in Drive, take the oldest capture without an
 * up-to-date model, download it into a new job, and when the job is done upload the model next
 * to the capture, exactly as the app's automatic mode does.
 *
 * Drive, the job queue and failure storage are passed in, so the rules are unit-tested.
 */

/** The parts of `DriveClient` this needs. */
export interface DriveApi {
  listCaptures(): Promise<DriveCapture[]>;
  listModels(): Promise<DriveModel[]>;
  download(fileId: string): Promise<Blob>;
  saveModel(file: File, capture: Pick<DriveCapture, 'roomId' | 'parents' | 'modifiedTime'>): Promise<string>;
}

export interface SyncHost {
  /** Whether the engine holds a Google authorization now. */
  connected(): boolean;
  drive(): DriveApi;
  /** True while any job (from any source) is queued or running: one at a time is enough. */
  busy(): boolean;
  /** Creates and queues a job for the downloaded capture; returns its id. */
  enqueue(capture: DriveCapture, archive: Uint8Array): Promise<string>;
  readModel(jobId: string): Promise<Uint8Array>;
  /** Captures that failed before (by `captureKey`), kept across restarts. */
  loadFailures(): Promise<string[]>;
  saveFailures(keys: string[]): Promise<void>;
}

/** Remembered failures: enough to never loop on a broken capture, small enough to store. */
const MAX_FAILURES = 100;

export class DriveSync {
  /** Jobs this sync started, by job id, with the capture they came from. */
  private readonly running = new Map<string, DriveCapture>();
  /** Done jobs whose model could not be uploaded yet (e.g. offline): retried on every look. */
  private readonly uploads = new Map<string, DriveCapture>();
  private checking = false;
  lastError: string | null = null;

  constructor(private readonly host: SyncHost) {}

  /** One look in Drive. Returns the capture it started, if any. */
  async tick(): Promise<DriveCapture | null> {
    if (this.checking || !this.host.connected()) return null;
    this.checking = true;
    try {
      for (const [jobId, capture] of this.uploads) {
        await this.upload(jobId, capture);
        this.uploads.delete(jobId);
      }
      if (this.host.busy() || this.running.size) return null;
      const drive = this.host.drive();
      const [captures, models, failures] = await Promise.all([
        drive.listCaptures(),
        drive.listModels(),
        this.host.loadFailures(),
      ]);
      const next = capturesToProcess(captures, models, new Set(failures))[0];
      if (!next) return null;
      const archive = new Uint8Array(await (await drive.download(next.id)).arrayBuffer());
      const jobId = await this.host.enqueue(next, archive);
      this.running.set(jobId, next);
      this.lastError = null;
      return next;
    } catch (error) {
      this.lastError = (error as Error).message;
      throw error;
    } finally {
      this.checking = false;
    }
  }

  /** Called for every finished job: uploads this sync's models, remembers its failures. */
  async finished(job: Pick<JobState, 'id' | 'status'>): Promise<void> {
    const capture = this.running.get(job.id);
    if (!capture) return;
    this.running.delete(job.id);
    if (job.status === 'cancelled') return; // the user's choice, not a broken capture
    if (job.status !== 'done') return this.remember(capture);
    try {
      await this.upload(job.id, capture);
    } catch (error) {
      this.uploads.set(job.id, capture); // the model is fine: upload it on the next look
      throw error;
    }
  }

  private async upload(jobId: string, capture: DriveCapture) {
    const bytes = await this.host.readModel(jobId);
    const file = new File([bytes], `${capture.name.replace(/\.zip$/i, '')}.glb`, { type: MODEL_MIME });
    await this.host.drive().saveModel(file, capture);
  }

  private async remember(capture: DriveCapture) {
    const all = (await this.host.loadFailures()).filter((k) => k !== captureKey(capture));
    all.push(captureKey(capture));
    await this.host.saveFailures(all.slice(-MAX_FAILURES));
  }
}

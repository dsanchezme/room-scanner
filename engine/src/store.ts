import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GrantStore, StoredGrant } from './google-oauth';
import type { JobState, JobStore } from './jobs';

/**
 * Jobs on disk: `<dataDir>/jobs/<id>/` holds `job.json`, the photos, the tools' work files,
 * `engine.log` and the result `model.glb`. State is written atomically (temp file + rename).
 */
export class FileJobStore implements JobStore {
  constructor(private readonly dataDir: string) {}

  dir(id: string) {
    return join(this.dataDir, 'jobs', id);
  }

  modelPath(id: string) {
    return join(this.dir(id), 'model.glb');
  }

  async list(): Promise<JobState[]> {
    const root = join(this.dataDir, 'jobs');
    await mkdir(root, { recursive: true });
    const jobs: JobState[] = [];
    for (const id of await readdir(root)) {
      try {
        jobs.push(JSON.parse(await readFile(join(root, id, 'job.json'), 'utf8')) as JobState);
      } catch {
        // A half-created job folder: ignore it.
      }
    }
    return jobs;
  }

  async save(job: JobState): Promise<void> {
    const dir = this.dir(job.id);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, 'job.json.tmp');
    await writeFile(tmp, JSON.stringify(job, null, 2));
    await rename(tmp, join(dir, 'job.json'));
  }

  async remove(id: string): Promise<void> {
    await rm(this.dir(id), { recursive: true, force: true });
  }

  /** Deletes the bulky work files of a finished job, keeping the model, state and log. */
  async clean(id: string): Promise<void> {
    const dir = this.dir(id);
    for (const name of ['images', 'dense', 'sparse', 'sparse-text', 'database.db', 'capture.zip', 'densify.ini']) {
      await rm(join(dir, name), { recursive: true, force: true });
    }
  }
}

/** Writes a small JSON file atomically (temp file + rename). */
async function writeJson(path: string, value: unknown) {
  await writeFile(`${path}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

/**
 * The engine's Google refresh token, in `<dataDir>/google.json`, inside the user's own profile
 * folder (`%LOCALAPPDATA%`), which Windows lets only that user (and administrators) read, the
 * same way command-line tools such as Google's `gcloud` keep their sign-in. It is deliberately
 * not wrapped with DPAPI: decrypting DPAPI data from a script is what password stealers do, so
 * security software rightly flags it.
 */
export class FileGrantStore implements GrantStore {
  private readonly path: string;

  constructor(dataDir: string) {
    this.path = join(dataDir, 'google.json');
  }

  async load(): Promise<StoredGrant | null> {
    const grant = await readJson<StoredGrant>(this.path);
    return grant && typeof grant.refreshToken === 'string' ? grant : null;
  }

  save(grant: StoredGrant): Promise<void> {
    return writeJson(this.path, grant);
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

/** Drive captures that failed in the engine (`<dataDir>/drive-failed.json`), by capture key. */
export class FileFailureStore {
  private readonly path: string;

  constructor(dataDir: string) {
    this.path = join(dataDir, 'drive-failed.json');
  }

  async load(): Promise<string[]> {
    const keys = await readJson<unknown>(this.path);
    return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : [];
  }

  save(keys: string[]): Promise<void> {
    return writeJson(this.path, keys);
  }
}

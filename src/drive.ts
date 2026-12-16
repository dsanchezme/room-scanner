/**
 * Minimal Google Drive v3 client for saving capture archives to the user's own Drive.
 *
 * Archives go in "Room Scanner/<project name>/", one file per space. The list of projects and
 * spaces that keeps devices in step (`sync.ts`) is one JSON file in "Room Scanner/".
 * Uses the `drive.file` scope only: the app can see and change just the files it created,
 * never the rest of the user's Drive. Uploads are resumable and chunked, so a large capture
 * survives a flaky mobile connection. `fetch` and the token source are injected for testing.
 */

/** Only files this app created or the user opened with it (shared by the app and the PC engine). */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER_NAME = 'Room Scanner';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const MODEL_MIME = 'model/gltf-binary';
const ZIP_MIME = 'application/zip';
const JSON_MIME = 'application/json';
/** File name of the project library in the app folder; it is found by `LIBRARY_TAG`, not by name. */
export const LIBRARY_NAME = 'projects.json';
const LIBRARY_TAG = { key: 'roomScanner', value: 'library' } as const;
/** Drive requires chunk sizes in multiples of 256 KiB. */
export const CHUNK_SIZE = 32 * 256 * 1024; // 8 MiB
const MAX_RETRIES = 5;

export type FetchFn = typeof fetch;
export type TokenFn = () => Promise<string>;

export interface UploadProgress {
  sentBytes: number;
  totalBytes: number;
}

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'DriveError';
  }
}

/** Escapes a value for use inside single quotes in a Drive search query. */
export function escapeQuery(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** Parses the `Range: bytes=0-1234` header of a 308 response into the next byte to send. */
export function nextOffsetFromRange(range: string | null): number {
  const match = range?.match(/bytes=0-(\d+)/);
  return match ? Number(match[1]) + 1 : 0;
}

/** The project a capture belongs to: its archive goes in a subfolder named after it. */
export interface DriveProject {
  id: string;
  /** Display name; the caller supplies a placeholder for unnamed projects. */
  name: string;
}

/** A Drive-safe folder name: no slashes (confusing in synced copies), trimmed, never empty. */
export function folderName(name: string): string {
  const clean = name
    .replace(/[\\/]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || 'Project';
}

/** Query parameters that move a file into `folderId` out of its other parents; '' if already there. */
export function moveParams(parents: readonly string[], folderId: string): string {
  const others = parents.filter((p) => p !== folderId);
  if (!others.length && parents.includes(folderId)) return '';
  const e = encodeURIComponent;
  return `&addParents=${e(folderId)}${others.length ? `&removeParents=${others.map(e).join(',')}` : ''}`;
}

/** A capture archive in Drive. */
export interface DriveCapture {
  id: string;
  name: string;
  roomId: string;
  parents: string[];
  /** RFC 3339, changes on every re-upload. */
  modifiedTime: string;
  size: number;
}

/** A processed model (GLB) in Drive. */
export interface DriveModel {
  id: string;
  name: string;
  roomId: string;
  /** `modifiedTime` of the capture the model was made from. */
  captureModifiedTime: string;
  modifiedTime: string;
  size: number;
}

interface DriveListedFile {
  id: string;
  name: string;
  parents?: string[];
  modifiedTime: string;
  size?: string;
  appProperties?: Record<string, string>;
}

export class DriveClient {
  constructor(
    private readonly getToken: TokenFn,
    private readonly fetchFn: FetchFn = (...args) => fetch(...args),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${await this.getToken()}`);
    return this.fetchFn(url, { ...init, headers });
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await this.request(url, init);
    if (!res.ok) throw new DriveError(`Drive request failed (${res.status})`, res.status);
    return (await res.json()) as T;
  }

  /** Finds the app's folder, creating it on first use. */
  async ensureFolder(): Promise<string> {
    const q = `name = '${escapeQuery(FOLDER_NAME)}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const found = await this.json<{ files: { id: string }[] }>(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&spaces=drive`,
    );
    if (found.files.length) return found.files[0].id;
    return this.createFolder({ name: FOLDER_NAME, mimeType: FOLDER_MIME });
  }

  /**
   * Finds the subfolder of a project inside the app folder, creating it on first use. It is
   * matched by the project id, so renaming the project renames the folder instead of making a
   * new one.
   */
  async ensureProjectFolder(rootId: string, project: DriveProject): Promise<string> {
    const q =
      `'${escapeQuery(rootId)}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false and ` +
      `appProperties has { key='projectId' and value='${escapeQuery(project.id)}' }`;
    const found = await this.json<{ files: { id: string; name: string }[] }>(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
    );
    const name = folderName(project.name);
    const existing = found.files[0];
    if (!existing) {
      return this.createFolder({
        name,
        mimeType: FOLDER_MIME,
        parents: [rootId],
        appProperties: { projectId: project.id },
      });
    }
    if (existing.name !== name) {
      await this.json(`${DRIVE_API}/files/${encodeURIComponent(existing.id)}?fields=id`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
    }
    return existing.id;
  }

  private async createFolder(metadata: Record<string, unknown>): Promise<string> {
    const created = await this.json<{ id: string }>(`${DRIVE_API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metadata),
    });
    return created.id;
  }

  /**
   * The archive previously saved for a room, if any, wherever it sits in the app's files
   * (matched by the room id, not the name). Older versions saved it straight in the app folder.
   */
  async findCapture(roomId: string): Promise<{ id: string; parents: string[] } | null> {
    const q =
      `trashed = false and mimeType != '${MODEL_MIME}' and ` +
      `appProperties has { key='roomId' and value='${escapeQuery(roomId)}' }`;
    const found = await this.json<{ files: { id: string; parents?: string[] }[] }>(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,parents)`,
    );
    const file = found.files[0];
    return file ? { id: file.id, parents: file.parents ?? [] } : null;
  }

  /**
   * Saves a room archive in its project's subfolder of the app folder, replacing the previous
   * upload of the same room (and moving it there if it was saved elsewhere). Returns the file id.
   */
  async saveCapture(
    file: File,
    roomId: string,
    project: DriveProject,
    onProgress?: (p: UploadProgress) => void,
  ): Promise<string> {
    const rootId = await this.ensureFolder();
    const folderId = await this.ensureProjectFolder(rootId, project);
    const existing = await this.findCapture(roomId);
    const metadata: Record<string, unknown> = { name: file.name, mimeType: file.type || 'application/zip' };
    if (!existing) {
      Object.assign(metadata, { parents: [folderId], appProperties: { roomId, projectId: project.id } });
    }
    const sessionUrl = await this.startResumable(metadata, file, existing, folderId);
    return this.uploadChunks(sessionUrl, file, onProgress);
  }

  /**
   * Migration from the flat layout: moves archives that sit straight in the app folder into
   * their project's subfolder, and tags them with the project id. `projectOf` maps a room id to
   * its project; archives of rooms it does not know (deleted on this phone) stay where they are.
   * Returns how many archives were moved. Safe to run any number of times.
   */
  async organizeCaptures(projectOf: (roomId: string) => DriveProject | undefined): Promise<number> {
    const rootId = await this.ensureFolder();
    const loose = await this.listLooseCaptures(rootId);
    const folders = new Map<string, Promise<string>>();
    let moved = 0;
    for (const capture of loose) {
      const project = projectOf(capture.roomId);
      if (!project) continue;
      if (!folders.has(project.id)) folders.set(project.id, this.ensureProjectFolder(rootId, project));
      const folderId = await folders.get(project.id)!;
      await this.json(
        `${DRIVE_API}/files/${encodeURIComponent(capture.id)}?fields=id${moveParams([rootId], folderId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appProperties: { projectId: project.id } }),
        },
      );
      moved++;
    }
    return moved;
  }

  /** Room archives directly inside the app folder (not in a project folder), all pages. */
  private async listLooseCaptures(rootId: string): Promise<{ id: string; roomId: string }[]> {
    const q = `'${escapeQuery(rootId)}' in parents and trashed = false and mimeType != '${FOLDER_MIME}'`;
    const result: { id: string; roomId: string }[] = [];
    let pageToken = '';
    do {
      const page = await this.json<{
        files: { id: string; appProperties?: Record<string, string> }[];
        nextPageToken?: string;
      }>(
        `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,appProperties)&pageSize=100` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
      );
      for (const f of page.files) {
        if (f.appProperties?.roomId) result.push({ id: f.id, roomId: f.appProperties.roomId });
      }
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return result;
  }

  /** Every capture archive the app saved, in any project folder, all pages. */
  async listCaptures(): Promise<DriveCapture[]> {
    const files = await this.listAll(`trashed = false and mimeType = '${ZIP_MIME}'`);
    return files
      .filter((f) => f.appProperties?.roomId)
      .map((f) => ({
        id: f.id,
        name: f.name,
        roomId: f.appProperties!.roomId,
        parents: f.parents ?? [],
        modifiedTime: f.modifiedTime,
        size: Number(f.size ?? 0),
      }));
  }

  /** Every processed model the app saved, all pages. */
  async listModels(): Promise<DriveModel[]> {
    const files = await this.listAll(`trashed = false and mimeType = '${MODEL_MIME}'`);
    return files
      .filter((f) => f.appProperties?.roomId)
      .map((f) => ({
        id: f.id,
        name: f.name,
        roomId: f.appProperties!.roomId,
        captureModifiedTime: f.appProperties!.captureModifiedTime ?? '',
        modifiedTime: f.modifiedTime,
        size: Number(f.size ?? 0),
      }));
  }

  /** The model saved for a space, if any. */
  async findModel(roomId: string): Promise<DriveModel | null> {
    return (await this.listModels()).find((m) => m.roomId === roomId) ?? null;
  }

  /** Downloads a file's content. */
  async download(fileId: string): Promise<Blob> {
    const res = await this.request(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`);
    if (!res.ok) throw new DriveError(`Download failed (${res.status})`, res.status);
    return res.blob();
  }

  /**
   * Saves the processed model of a space next to its capture (same folder), replacing the
   * previous model of that space. `captureModifiedTime` records which upload of the capture it
   * was made from, so a newer capture is processed again.
   */
  async saveModel(
    file: File,
    capture: Pick<DriveCapture, 'roomId' | 'parents' | 'modifiedTime'>,
    onProgress?: (p: UploadProgress) => void,
  ): Promise<string> {
    const existing = await this.findModel(capture.roomId);
    const folderId = capture.parents[0] ?? (await this.ensureFolder());
    const metadata: Record<string, unknown> = {
      name: file.name,
      mimeType: MODEL_MIME,
      appProperties: { roomId: capture.roomId, captureModifiedTime: capture.modifiedTime },
    };
    if (!existing) metadata.parents = [folderId];
    const sessionUrl = await this.startResumable(
      metadata,
      file,
      existing ? { id: existing.id, parents: [folderId] } : null,
      folderId,
    );
    return this.uploadChunks(sessionUrl, file, onProgress);
  }

  /**
   * The project library (see `sync.ts`), if this Google account has one: a JSON file in the app
   * folder, found by its tag rather than its name. Returns its file id.
   */
  async findLibrary(): Promise<string | null> {
    const q = `trashed = false and appProperties has { key='${LIBRARY_TAG.key}' and value='${LIBRARY_TAG.value}' }`;
    const found = await this.json<{ files: { id: string }[] }>(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&orderBy=createdTime&spaces=drive`,
    );
    return found.files[0]?.id ?? null;
  }

  /** Reads the library file as JSON; anything that does not parse reads as null. */
  async readLibrary(fileId: string): Promise<unknown> {
    const text = await (await this.download(fileId)).text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }

  /**
   * Writes the library: replaces the content of `fileId`, or creates the file in the app folder
   * when there is none yet. Small file, so a single multipart request. Returns the file id.
   */
  async writeLibrary(data: unknown, fileId: string | null): Promise<string> {
    const metadata: Record<string, unknown> = { name: LIBRARY_NAME, mimeType: JSON_MIME };
    if (!fileId) {
      metadata.parents = [await this.ensureFolder()];
      metadata.appProperties = { [LIBRARY_TAG.key]: LIBRARY_TAG.value };
    }
    const boundary = `room-scanner-${crypto.randomUUID()}`;
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
      `--${boundary}\r\nContent-Type: ${JSON_MIME}\r\n\r\n${JSON.stringify(data, null, 1)}\r\n`,
      `--${boundary}--`,
    ]);
    const url = fileId
      ? `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id`
      : `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id`;
    const written = await this.json<{ id: string }>(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return written.id;
  }

  private async listAll(q: string): Promise<DriveListedFile[]> {
    const result: DriveListedFile[] = [];
    let pageToken = '';
    do {
      const page = await this.json<{ files: DriveListedFile[]; nextPageToken?: string }>(
        `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,parents,modifiedTime,size,appProperties)&pageSize=100&spaces=drive` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
      );
      result.push(...page.files);
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return result;
  }

  private async startResumable(
    metadata: Record<string, unknown>,
    file: File,
    existing: { id: string; parents: string[] } | null,
    folderId: string,
  ) {
    const url = existing
      ? `${DRIVE_UPLOAD}/files/${encodeURIComponent(existing.id)}?uploadType=resumable&fields=id${moveParams(existing.parents, folderId)}`
      : `${DRIVE_UPLOAD}/files?uploadType=resumable&fields=id`;
    const res = await this.request(url, {
      method: existing ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': String(metadata.mimeType),
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify(metadata),
    });
    const location = res.headers.get('Location');
    if (!res.ok || !location) throw new DriveError(`Could not start the upload (${res.status})`, res.status);
    return location;
  }

  /** Sends the file in chunks; on network errors or 5xx it asks Drive where to resume. */
  private async uploadChunks(sessionUrl: string, file: File, onProgress?: (p: UploadProgress) => void) {
    const total = file.size;
    let offset = 0;
    let retries = 0;
    for (;;) {
      const end = Math.min(offset + CHUNK_SIZE, total);
      let res: Response | null = null;
      let failure: unknown = null;
      try {
        res = await this.fetchFn(sessionUrl, {
          method: 'PUT',
          headers: { 'Content-Range': total ? `bytes ${offset}-${end - 1}/${total}` : 'bytes */0' },
          body: file.slice(offset, end),
        });
      } catch (error) {
        failure = error;
      }

      if (res && (res.status === 200 || res.status === 201)) {
        onProgress?.({ sentBytes: total, totalBytes: total });
        return ((await res.json()) as { id: string }).id;
      }
      if (res?.status === 308) {
        offset = nextOffsetFromRange(res.headers.get('Range'));
        retries = 0;
        onProgress?.({ sentBytes: offset, totalBytes: total });
        continue;
      }
      if (res && res.status < 500 && res.status !== 429) {
        throw new DriveError(`Upload failed (${res.status})`, res.status);
      }

      // Network error, 5xx or 429: back off, then ask Drive what it already has.
      if (++retries > MAX_RETRIES) throw failure ?? new DriveError('Upload failed after retries', res?.status ?? 0);
      await this.sleep(2 ** retries * 500);
      const status = await this.queryStatus(sessionUrl, total);
      if (status.id) {
        onProgress?.({ sentBytes: total, totalBytes: total });
        return status.id;
      }
      offset = status.offset ?? offset;
    }
  }

  /** Asks an upload session how far it got. Unknown (still offline) leaves `offset` undefined. */
  private async queryStatus(sessionUrl: string, total: number): Promise<{ offset?: number; id?: string }> {
    try {
      const res = await this.fetchFn(sessionUrl, { method: 'PUT', headers: { 'Content-Range': `bytes */${total}` } });
      if (res.status === 308) return { offset: nextOffsetFromRange(res.headers.get('Range')) };
      if (res.status === 200 || res.status === 201) return { id: ((await res.json()) as { id: string }).id };
    } catch {
      // Still offline: keep the last known offset.
    }
    return {};
  }
}

import type { Project, Room } from './db';
import { OBJECT_LIBRARY_ID } from './objects';

/**
 * Pure rules for keeping projects and spaces in step across devices.
 *
 * There is no server: the "database" is one JSON file, the library, kept in the user's own Google
 * Drive (see `DriveClient.readLibrary`). Each device merges its local records with the library and
 * writes the result back. Records carry the time of their last change (`updatedAt`); the newer copy
 * of a record wins. Deletions are kept as tombstones, so a space deleted on the phone is also
 * deleted on the PC instead of coming back on the next sync.
 *
 * Scanned objects travel the same way as spaces, under the object library's reserved project id.
 *
 * Only metadata travels: names, floors, kinds and tape measurements. Photos travel in the capture
 * .zip that the user saves to Drive, and processed models in their .glb. A project's location never
 * leaves the device it was recorded on.
 */

export const LIBRARY_FORMAT = 'room-scanner-library';
export const LIBRARY_VERSION = 1;

/** A project as stored in the library: without its location, which stays on the device. */
export type SyncedProject = Omit<Project, 'location'>;

/** A deleted project or space, remembered so that other devices delete it too. */
export interface Tombstone {
  id: string;
  kind: 'project' | 'room';
  deletedAt: number;
}

export interface Library {
  format: typeof LIBRARY_FORMAT;
  version: number;
  projects: SyncedProject[];
  rooms: Room[];
  deleted: Tombstone[];
}

/** What a device holds locally, in the shape the merge works on. */
export interface LocalState {
  projects: Project[];
  rooms: Room[];
  deleted: Tombstone[];
}

/** The changes a device must make to its own records after a merge. */
export interface LocalPlan {
  putProjects: Project[];
  putRooms: Room[];
  deleteProjects: string[];
  deleteRooms: string[];
  /** Every tombstone of the merged library, to remember locally. */
  deleted: Tombstone[];
}

/** Thrown when the library was written by a newer version of the app, which this one must not overwrite. */
export class LibraryVersionError extends Error {
  constructor(readonly version: number) {
    super(`The project library has version ${version}; this app understands up to ${LIBRARY_VERSION}`);
    this.name = 'LibraryVersionError';
  }
}

/** Time of the last change of a record; records saved before `updatedAt` existed use `createdAt`. */
export function stampOf(record: { createdAt: number; updatedAt?: number }): number {
  return record.updatedAt ?? record.createdAt;
}

export function emptyLibrary(): Library {
  return { format: LIBRARY_FORMAT, version: LIBRARY_VERSION, projects: [], rooms: [], deleted: [] };
}

/** The library form of a device's records: sorted by id, projects without their location. */
export function toLibrary(local: LocalState): Library {
  return normalize({
    ...emptyLibrary(),
    projects: local.projects.map(withoutLocation),
    rooms: local.rooms,
    deleted: local.deleted,
  });
}

function withoutLocation(project: Project): SyncedProject {
  const rest: Project = { ...project };
  delete rest.location;
  return rest;
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function normalize(library: Library): Library {
  return {
    ...library,
    projects: [...library.projects].sort(byId),
    rooms: [...library.rooms].sort(byId),
    deleted: [...library.deleted].sort(byId),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isString = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isProject(v: unknown): v is SyncedProject {
  return isObject(v) && isString(v.id) && isString(v.name) && isTime(v.createdAt);
}

function isRoom(v: unknown): v is Room {
  return (
    isObject(v) &&
    isString(v.id) &&
    isString(v.projectId) &&
    isString(v.name) &&
    isString(v.floor) &&
    isTime(v.createdAt) &&
    Array.isArray(v.measures)
  );
}

function isTombstone(v: unknown): v is Tombstone {
  return isObject(v) && isString(v.id) && (v.kind === 'project' || v.kind === 'room') && isTime(v.deletedAt);
}

/**
 * Reads a library file. Malformed records are skipped rather than failing the whole sync; a file
 * that is not a library at all is treated as empty. A newer version throws `LibraryVersionError`.
 */
export function parseLibrary(data: unknown): Library {
  if (!isObject(data) || data.format !== LIBRARY_FORMAT) return emptyLibrary();
  const version = isTime(data.version) ? data.version : 0;
  if (version > LIBRARY_VERSION) throw new LibraryVersionError(version);
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return normalize({
    ...emptyLibrary(),
    projects: list(data.projects)
      .filter(isProject)
      .map((p) => withoutLocation(p as Project)),
    rooms: list(data.rooms).filter(isRoom),
    deleted: list(data.deleted).filter(isTombstone),
  });
}

/**
 * Of two copies of a record, the one changed last. Exact ties are broken by content, so every
 * device picks the same copy and they cannot disagree forever.
 */
function newer<T extends { createdAt: number; updatedAt?: number }>(a: T | undefined, b: T | undefined): T {
  if (!a) return b!;
  if (!b) return a;
  if (stampOf(a) !== stampOf(b)) return stampOf(b) > stampOf(a) ? b : a;
  return canonical(b) > canonical(a) ? b : a;
}

function mergeById<T extends { id: string; createdAt: number; updatedAt?: number }>(a: T[], b: T[]): Map<string, T> {
  const merged = new Map(a.map((r) => [r.id, r]));
  for (const record of b) merged.set(record.id, newer(merged.get(record.id), record));
  return merged;
}

/**
 * Merges two libraries. Each record keeps its newest copy. A deletion wins over every copy changed
 * before it and loses to a change made after it, so work done on one device while another deleted
 * the record is never lost. A project stays alive while any of its spaces changed after the project
 * was deleted. The result is the same whatever the order of the arguments, except on exact ties.
 */
export function mergeLibraries(a: Library, b: Library): Library {
  const deletedAt = new Map<string, Tombstone>();
  for (const t of [...a.deleted, ...b.deleted]) {
    const known = deletedAt.get(t.id);
    if (!known || t.deletedAt > known.deletedAt) deletedAt.set(t.id, t);
  }
  const outlives = (id: string, stamp: number) => stamp > (deletedAt.get(id)?.deletedAt ?? -Infinity);

  const rooms = [...mergeById(a.rooms, b.rooms).values()].filter((r) => outlives(r.id, stampOf(r)));
  const latestRoom = new Map<string, number>();
  for (const room of rooms) {
    latestRoom.set(room.projectId, Math.max(latestRoom.get(room.projectId) ?? -Infinity, stampOf(room)));
  }
  const projects = [...mergeById(a.projects, b.projects).values()].filter((p) =>
    outlives(p.id, Math.max(stampOf(p), latestRoom.get(p.id) ?? -Infinity)),
  );
  const liveProjects = new Set(projects.map((p) => p.id));
  const liveIds = new Set([...projects.map((p) => p.id), ...rooms.map((r) => r.id)]);

  return normalize({
    ...emptyLibrary(),
    projects,
    // A space whose project is gone everywhere cannot be shown; it goes with its project.
    // Scanned objects belong to the object library, which has no project record.
    rooms: rooms.filter((r) => liveProjects.has(r.projectId) || r.projectId === OBJECT_LIBRARY_ID),
    // A record that came back to life no longer needs its tombstone.
    deleted: [...deletedAt.values()].filter((t) => !liveIds.has(t.id)),
  });
}

/** True if two libraries hold the same records, so nothing needs to be written. */
export function sameLibrary(a: Library, b: Library): boolean {
  return canonical(normalize(a)) === canonical(normalize(b));
}

/**
 * What a device must change so that its records match the merged library. Records the device
 * already has in their newest form are left alone; a project's local location is kept.
 */
export function planLocal(local: LocalState, merged: Library): LocalPlan {
  const localProjects = new Map(local.projects.map((p) => [p.id, p]));
  const localRooms = new Map(local.rooms.map((r) => [r.id, r]));
  const mergedProjects = new Set(merged.projects.map((p) => p.id));
  const mergedRooms = new Set(merged.rooms.map((r) => r.id));

  const putProjects = merged.projects
    .filter((project) => differs(localProjects.get(project.id), project))
    .map((project) => {
      const location = localProjects.get(project.id)?.location;
      return location ? { ...project, location } : project;
    });
  const putRooms = merged.rooms.filter((room) => differs(localRooms.get(room.id), room));

  return {
    putProjects,
    putRooms,
    deleteProjects: local.projects.filter((p) => !mergedProjects.has(p.id)).map((p) => p.id),
    deleteRooms: local.rooms.filter((r) => !mergedRooms.has(r.id)).map((r) => r.id),
    deleted: merged.deleted,
  };
}

/** True if the device's copy (compared without its location) is not the merged one. */
function differs(mine: Project | Room | undefined, merged: SyncedProject | Room): boolean {
  if (!mine) return true;
  const comparable = 'location' in mine ? withoutLocation(mine as Project) : mine;
  return canonical(comparable) !== canonical(merged);
}

/** JSON with keys sorted at every level, so equal records compare equal whatever their key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isObject(v) && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v,
  );
}

/** True if a plan changes nothing on the device. */
export function isEmptyPlan(plan: LocalPlan): boolean {
  return !plan.putProjects.length && !plan.putRooms.length && !plan.deleteProjects.length && !plan.deleteRooms.length;
}

/** The device side of a sync: its own records. */
export interface SyncStore {
  read(): Promise<LocalState>;
  apply(plan: LocalPlan): Promise<void>;
}

/** The shared side of a sync: the library file in the user's Drive. */
export interface SyncRemote {
  findLibrary(): Promise<string | null>;
  readLibrary(fileId: string): Promise<unknown>;
  writeLibrary(data: Library, fileId: string | null): Promise<string>;
}

export interface SyncOutcome {
  /** Records on this device were added, changed or deleted. */
  changedLocal: boolean;
  /** The library in Drive was created or rewritten. */
  wroteRemote: boolean;
}

/**
 * One round of sync: merge this device's records with the library, apply what is new here and
 * write back what is new there. Running it again with nothing changed does nothing.
 */
export async function syncOnce(store: SyncStore, remote: SyncRemote): Promise<SyncOutcome> {
  const local = await store.read();
  const fileId = await remote.findLibrary();
  const shared = fileId ? parseLibrary(await remote.readLibrary(fileId)) : emptyLibrary();
  const merged = mergeLibraries(toLibrary(local), shared);

  const plan = planLocal(local, merged);
  const changedLocal = !isEmptyPlan(plan);
  await store.apply(plan);

  const wroteRemote = !fileId || !sameLibrary(merged, shared);
  if (wroteRemote) await remote.writeLibrary(merged, fileId);
  return { changedLocal, wroteRemote };
}

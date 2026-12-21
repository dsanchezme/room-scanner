import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import type { GeoPoint } from './projects';
import { KIND_PROFILES, profileOf, type CaptureKind, type ObjectMode, type RoomMode } from './kinds';
import type { ArPlace, ArTarget } from './ar';
import type { FloorPlan } from './floor-plan';
import type { SessionTrace } from './room-trace';
import type { PhotoSource } from './photo-camera';
import type { MatSighting } from './mat';
import type { SurfaceHit } from './surface';
import { OBJECT_LIBRARY_ID } from './objects';
import type { ModelBox, ModelResult } from './model-format';
import { stampOf, type LocalPlan, type LocalState, type Tombstone } from './sync';

/**
 * Local persistence (IndexedDB). Everything is kept on the device, so capture works offline.
 * When the user connects Google, projects and spaces (not photos) are also kept in step with
 * their other devices through a file in their own Drive (`sync.ts`).
 */

export const MEASURE_KEYS = [
  'length',
  'width',
  'height',
  'door',
  'diagonal',
  'stepRise',
  'stepRun',
  'stairWidth',
  'facadeWidth',
  'objectLength',
  'objectWidth',
  'objectHeight',
] as const;
export type MeasureKey = (typeof MEASURE_KEYS)[number];

/**
 * A tape measurement typed by the user. Values are never inferred or invented:
 * `null` means the measurement is still pending.
 */
export interface Measure {
  key: MeasureKey;
  required: boolean;
  valueCm: number | null;
}

/** A named group of spaces, for example a whole house. */
export interface Project {
  id: string;
  /** May be empty for the project created when migrating older data; the UI shows a placeholder. */
  name: string;
  createdAt: number;
  /** Where the project was created, if the user allowed location. Stays on this device. */
  location?: GeoPoint;
  /** Last change to the project itself (epoch ms); set by `saveProject`. */
  updatedAt?: number;
  /**
   * The outer walls' thickness of each floor (meters, by floor name), taped by the user at a
   * window or the front door (MEASURED). Read it with `outerThickness` (`floor-join.ts`).
   */
  outerWallM?: Record<string, number>;
}

/** A space of a project, or a scanned object (`projectId` is then `OBJECT_LIBRARY_ID`). */
export interface Room {
  id: string;
  projectId: string;
  /** Missing on spaces saved before kinds existed; read it with `kindOf`. */
  kind?: CaptureKind;
  /** For an object: walked around (the default) or turned in the hand. Read it with `profileOf`. */
  objectMode?: ObjectMode;
  /** For a room: photosphere (the default) or walked round with AR tracking. Read it with `profileOf`. */
  roomMode?: RoomMode;
  name: string;
  floor: string;
  createdAt: number;
  measures: Measure[];
  /** When the capture was last saved to Google Drive (epoch ms), if ever. */
  driveSavedAt?: number;
  /** When the capture was last exported as a .zip (epoch ms), if ever. */
  exportedAt?: number;
  /** Last change to the space or its photos (epoch ms); set by `saveRoom`. */
  updatedAt?: number;
  /** AR captures: where the chosen object is in the AR session's space (`ar.ts`). */
  arTarget?: ArTarget;
  /**
   * The floor plan drawn with AR tracking (`floor-plan.ts`): walls, doors, windows and the
   * ceiling height, all ESTIMATED. Synced with the space; read it with `parsePlan`.
   */
  plan?: FloorPlan;
  /**
   * Rooms walked with AR: the room as it was traced at the start of the walk, in the walk's own
   * AR session space (`room-trace.ts`), so its processing can use the corners and openings.
   * Dropped when the walk is redone. Read it with `parseTrace`.
   */
  walkTrace?: SessionTrace;
}

export interface Shot {
  id: string;
  roomId: string;
  blob: Blob;
  width: number;
  height: number;
  takenAt: number;
  headingDeg: number | null;
  pitchDeg: number | null;
  /** Capture place (0-based) the photo was taken from. */
  spot: number;
  sharpness: number;
  stepsSinceLast: number;
  auto: boolean;
  /**
   * The object the user chose by tapping it (`selection.ts`), where it shows in this photo:
   * shares of the photo. Missing when nothing was chosen, or for photos of a space.
   */
  target?: { x: number; y: number; box: { x: number; y: number; w: number; h: number } };
  /** That object's outline in this photo (PNG, black and white, `png.ts`); added once computed. */
  mask?: Blob;
  /**
   * Scan mat captures: the mat's markers found in this photo (`mat.ts`), corners in the photo's
   * pixels; added once computed. An empty list means the photo was looked at and shows none.
   */
  mat?: MatSighting[];
  /** AR captures: where the camera was and its lens, from the phone's AR tracking (`ar.ts`). */
  ar?: ArPlace;
  /**
   * Rooms walked with AR tracking: surfaces AR tracking found under a grid of rays in the same
   * frame (`surface.ts`), in the session's space. Missing in photos taken before they were kept.
   */
  surface?: SurfaceHit[];
  /** Where the photo came from (`photo-camera.ts`); missing in photos saved before it was recorded. */
  source?: PhotoSource;
}

/**
 * The processed 3D model of a space, kept on this device for the viewer. Keyed by the space id;
 * a model processed from a capture of another device may have no matching space here.
 */
export interface StoredModel {
  roomId: string;
  glb: Blob;
  result: ModelResult;
  /** The user's furniture layout; starts as the detected boxes. */
  objects: ModelBox[];
  /** Colors the user picked for parts of the model (`#rrggbb` by part), over the scanned ones. Kept on this device. */
  colors?: Record<string, string>;
  receivedAt: number;
  /** Where it came from: this PC's engine, Google Drive, a file the user opened, or this phone. */
  source: 'engine' | 'drive' | 'file' | 'phone';
  /** Drive file id and its modified time, to notice a newer model there. */
  driveFileId?: string;
  driveModifiedTime?: string;
}

interface Schema extends DBSchema {
  projects: { key: string; value: Project };
  rooms: { key: string; value: Room; indexes: { byProject: string } };
  shots: { key: string; value: Shot; indexes: { byRoom: string } };
  models: { key: string; value: StoredModel };
  tombstones: { key: string; value: Tombstone };
}

const DB_NAME = 'room-scanner';
const DB_VERSION = 4;

let dbPromise: Promise<IDBPDatabase<Schema>> | null = null;

function db() {
  dbPromise ??= openDB<Schema>(DB_NAME, DB_VERSION, {
    async upgrade(database, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        database.createObjectStore('rooms', { keyPath: 'id' });
        database.createObjectStore('shots', { keyPath: 'id' }).createIndex('byRoom', 'roomId');
      }
      if (oldVersion < 2) {
        // v2: spaces belong to projects. Existing spaces move into one unnamed project.
        database.createObjectStore('projects', { keyPath: 'id' });
        const rooms = tx.objectStore('rooms');
        rooms.createIndex('byProject', 'projectId');
        const legacy = (await rooms.getAll()) as Partial<Room>[];
        if (legacy.length) {
          const project = newProject('');
          await tx.objectStore('projects').put(project);
          for (const room of legacy) await rooms.put({ ...room, projectId: project.id } as Room);
        }
      }
      if (oldVersion < 3) {
        // v3: processed models for the viewer.
        database.createObjectStore('models', { keyPath: 'roomId' });
      }
      if (oldVersion < 4) {
        // v4: deleted projects and spaces, so other devices delete them too.
        database.createObjectStore('tombstones', { keyPath: 'id' });
      }
    },
  });
  return dbPromise;
}

/** Closes the connection; used by tests to start from a clean database. */
export async function closeDb() {
  if (dbPromise) (await dbPromise).close();
  dbPromise = null;
}

export const uid = () => crypto.randomUUID();

type ChangeListener = () => void;
const changeListeners = new Set<ChangeListener>();

/**
 * Calls `listener` after the user changes a project or a space on this device (not after a sync
 * applies changes from elsewhere). Returns a function that stops it.
 */
export function onLocalChange(listener: ChangeListener): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function changed() {
  changeListeners.forEach((listener) => listener());
}

/** The tape measurements asked for a kind of space, all pending. */
export function measuresFor(kind: CaptureKind): Measure[] {
  return KIND_PROFILES[kind].measures.map(({ key, required }) => ({ key, required, valueCm: null }));
}

export function pendingRequiredCount(room: Room) {
  return room.measures.filter((m) => m.required && m.valueCm == null).length;
}

/** Parses a user-typed measurement; anything that is not a positive number becomes pending. */
export function parseMeasure(raw: unknown): number | null {
  const value = parseFloat(String(raw ?? '').replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function newProject(name: string, location?: GeoPoint, now = Date.now()): Project {
  return { id: uid(), name: name.trim(), createdAt: now, ...(location ? { location } : {}) };
}

export async function listProjects() {
  return (await (await db()).getAll('projects')).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getProject(id: string) {
  return (await db()).get('projects', id);
}

/** Saves a project and stamps `updatedAt`, which decides which copy wins in a sync. */
export async function saveProject(project: Project, now = Date.now()) {
  project.updatedAt = now;
  await (await db()).put('projects', project);
  changed();
}

const DELETE_STORES = ['projects', 'rooms', 'shots', 'models', 'tombstones'] as const;
type DeleteTx = IDBPTransaction<Schema, typeof DELETE_STORES, 'readwrite'>;

/** Removes a space, its photos and its model inside a transaction over `DELETE_STORES`. */
async function removeRoom(tx: DeleteTx, id: string) {
  const shots = tx.objectStore('shots');
  for (const key of await shots.index('byRoom').getAllKeys(id)) await shots.delete(key);
  await tx.objectStore('models').delete(id);
  await tx.objectStore('rooms').delete(id);
}

/** Removes a project with all of its spaces inside a transaction over `DELETE_STORES`; returns their ids. */
async function removeProject(tx: DeleteTx, id: string) {
  const roomIds = await tx.objectStore('rooms').index('byProject').getAllKeys(id);
  for (const roomId of roomIds) await removeRoom(tx, roomId);
  await tx.objectStore('projects').delete(id);
  return roomIds;
}

async function deleteTx(): Promise<DeleteTx> {
  return (await db()).transaction(DELETE_STORES, 'readwrite');
}

/** Deletes a project with all of its spaces and their photos, in one transaction. */
export async function deleteProject(id: string, now = Date.now()) {
  const tx = await deleteTx();
  const tombstones = tx.objectStore('tombstones');
  for (const roomId of await removeProject(tx, id)) await tombstones.put({ id: roomId, kind: 'room', deletedAt: now });
  await tombstones.put({ id, kind: 'project', deletedAt: now });
  await tx.done;
  changed();
}

export function newRoom(
  projectId: string,
  name: string,
  floor: string,
  kind: CaptureKind = 'room',
  now = Date.now(),
  roomMode: RoomMode = 'sphere',
): Room {
  const ar = kind === 'room' && roomMode === 'ar';
  return {
    id: uid(),
    projectId,
    kind,
    ...(ar ? { roomMode } : {}),
    name: name.trim(),
    floor: floor.trim(),
    createdAt: now,
    // A room walked with AR is scaled by the tracking: its tape values are optional checks.
    measures: ar
      ? profileOf({ kind, roomMode }).measures.map(({ key, required }) => ({ key, required, valueCm: null }))
      : measuresFor(kind),
  };
}

/** A new scanned object in the object library: no project, no floor. */
export function newObject(name: string, now = Date.now(), mode: ObjectMode = 'orbit'): Room {
  const object = newRoom(OBJECT_LIBRARY_ID, name, '', 'object', now);
  if (mode === 'orbit') return object;
  const withMode: Room = { ...object, objectMode: mode };
  return {
    ...withMode,
    measures: profileOf(withMode).measures.map(({ key, required }) => ({ key, required, valueCm: null })),
  };
}

/**
 * The object set to be scanned another way (after a way that failed for it): the measurements its
 * new way asks for keep the values already taken, and where an AR capture found it is dropped.
 */
export function withObjectMode(object: Room, mode: ObjectMode): Room {
  const switched: Room = { ...object, objectMode: mode };
  delete switched.arTarget;
  const taken = new Map(object.measures.map((m) => [m.key, m.valueCm]));
  return {
    ...switched,
    measures: profileOf(switched).measures.map(({ key, required }) => ({
      key,
      required,
      valueCm: taken.get(key) ?? null,
    })),
  };
}

/** Scanned objects of the library, newest first. */
export function listObjects() {
  return listRooms(OBJECT_LIBRARY_ID);
}

/** Spaces of one project, newest first. */
export async function listRooms(projectId: string) {
  return (await (await db()).getAllFromIndex('rooms', 'byProject', projectId)).sort(
    (a, b) => b.createdAt - a.createdAt,
  );
}

export async function countRooms(projectId: string) {
  return (await db()).countFromIndex('rooms', 'byProject', projectId);
}

export async function getRoom(id: string) {
  return (await db()).get('rooms', id);
}

/** Saves a space and stamps `updatedAt`, which orders "continue where you left off". */
export async function saveRoom(room: Room, now = Date.now()) {
  room.updatedAt = now;
  await (await db()).put('rooms', room);
  changed();
}

/**
 * Records that a space reached Drive. Reads the space afresh, so edits made while a long
 * upload ran (a new name, a measurement) are kept. Does nothing if the space was deleted.
 */
export async function markDriveSaved(id: string, now = Date.now()) {
  const room = await getRoom(id);
  if (!room) return;
  room.driveSavedAt = now;
  await saveRoom(room, now);
}

/** Every space of every project. */
export async function listAllRooms() {
  return (await db()).getAll('rooms');
}

/** When the capture last left the phone, by Drive or as a .zip; undefined if never. */
export function lastSentAt(room: Pick<Room, 'driveSavedAt' | 'exportedAt'>): number | undefined {
  const times = [room.driveSavedAt, room.exportedAt].filter((t): t is number => t != null);
  return times.length ? Math.max(...times) : undefined;
}

/** Deletes a room together with all of its photos and its model, in one transaction. */
export async function deleteRoom(id: string, now = Date.now()) {
  const tx = await deleteTx();
  await removeRoom(tx, id);
  await tx.objectStore('tombstones').put({ id, kind: 'room', deletedAt: now });
  await tx.done;
  changed();
}

/** Everything a sync needs from this device: projects, spaces and deletions. */
export async function readLocalState(): Promise<LocalState> {
  const tx = (await db()).transaction(['projects', 'rooms', 'tombstones']);
  const [projects, rooms, deleted] = await Promise.all([
    tx.objectStore('projects').getAll(),
    tx.objectStore('rooms').getAll(),
    tx.objectStore('tombstones').getAll(),
  ]);
  await tx.done;
  return { projects, rooms, deleted };
}

/**
 * Applies the result of a sync in one transaction. Records are stored exactly as they came (their
 * `updatedAt` is not stamped again) and no change listener is called, so a sync does not cause
 * another one. Deleting a space or project here also deletes its photos on this device.
 */
export async function applySyncPlan(plan: LocalPlan) {
  const tx = await deleteTx();
  const projects = tx.objectStore('projects');
  const rooms = tx.objectStore('rooms');
  const deletedAt = new Map(plan.deleted.map((t) => [t.id, t.deletedAt]));
  // The user may have changed a record while the sync ran: such a newer copy is kept, and the
  // change listener has already asked for another sync that will send it.
  const editedSince = (current: Project | Room | undefined, stamp: number) => !!current && stampOf(current) > stamp;

  for (const id of plan.deleteRooms) {
    if (!editedSince(await rooms.get(id), deletedAt.get(id) ?? Infinity)) await removeRoom(tx, id);
  }
  for (const id of plan.deleteProjects) {
    if (!editedSince(await projects.get(id), deletedAt.get(id) ?? Infinity)) await removeProject(tx, id);
  }
  for (const project of plan.putProjects) {
    if (!editedSince(await projects.get(project.id), stampOf(project))) await projects.put(project);
  }
  for (const room of plan.putRooms) {
    if (!editedSince(await rooms.get(room.id), stampOf(room))) await rooms.put(room);
  }
  const tombstones = tx.objectStore('tombstones');
  for (const tombstone of plan.deleted) await tombstones.put(tombstone);
  await tx.done;
}

export async function getModel(roomId: string) {
  return (await db()).get('models', roomId);
}

/** Every stored model, newest first. */
export async function listModels() {
  return (await (await db()).getAll('models')).sort((a, b) => b.receivedAt - a.receivedAt);
}

export async function saveModel(model: StoredModel) {
  await (await db()).put('models', model);
}

export async function hasModel(roomId: string) {
  return (await (await db()).getKey('models', roomId)) !== undefined;
}

/** Saves the user's furniture layout of a model. Does nothing if the model was deleted. */
export async function saveLayout(roomId: string, objects: ModelBox[]) {
  const model = await getModel(roomId);
  if (!model) return;
  model.objects = objects;
  await saveModel(model);
}

/** Keeps the colors the user picked for a model's parts; an empty set goes back to the scanned ones. */
export async function saveColors(roomId: string, colors: Record<string, string>) {
  const model = await getModel(roomId);
  if (!model) return;
  if (Object.keys(colors).length) model.colors = colors;
  else delete model.colors;
  await saveModel(model);
}

export async function deleteModel(roomId: string) {
  await (await db()).delete('models', roomId);
}

export async function addShot(shot: Shot) {
  await (await db()).put('shots', shot);
}

/** Stores several photos in one transaction (all or none). */
export async function addShots(shots: readonly Shot[]) {
  const tx = (await db()).transaction('shots', 'readwrite');
  for (const shot of shots) await tx.store.put(shot);
  await tx.done;
}

/** Adds the chosen object's outline to a photo already stored; false if the photo is gone. */
export async function setShotMask(id: string, target: NonNullable<Shot['target']>, mask: Blob) {
  const tx = (await db()).transaction('shots', 'readwrite');
  const shot = await tx.store.get(id);
  if (shot) await tx.store.put({ ...shot, target, mask });
  await tx.done;
  return !!shot;
}

/** Keeps the scan mat's markers found in a photo (`Shot.mat`). False if the photo is gone. */
export async function setShotMat(id: string, sightings: MatSighting[]) {
  const tx = (await db()).transaction('shots', 'readwrite');
  const shot = await tx.store.get(id);
  if (shot) await tx.store.put({ ...shot, mat: sightings });
  await tx.done;
  return !!shot;
}

/** Deletes every photo of a space (an AR capture starting over), in one transaction. */
export async function deleteShots(roomId: string) {
  const tx = (await db()).transaction('shots', 'readwrite');
  for (const key of await tx.store.index('byRoom').getAllKeys(roomId)) await tx.store.delete(key);
  await tx.done;
  changed();
}

export async function listShots(roomId: string) {
  return (await (await db()).getAllFromIndex('shots', 'byRoom', roomId)).sort((a, b) => a.takenAt - b.takenAt);
}

/** Number of photos per capture place or pass (index = `Shot.spot`), without reading the photos. */
export async function shotsPerSpot(roomId: string): Promise<number[]> {
  const counts: number[] = [];
  let cursor = await (await db()).transaction('shots').store.index('byRoom').openCursor(roomId);
  while (cursor) {
    const spot = cursor.value.spot;
    counts[spot] = (counts[spot] ?? 0) + 1;
    cursor = await cursor.continue();
  }
  return Array.from(counts, (n) => n ?? 0);
}

export async function countShots(roomId: string) {
  return (await db()).countFromIndex('shots', 'byRoom', roomId);
}

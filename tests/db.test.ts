import { afterEach, describe, expect, it } from 'vitest';
import { openDB } from 'idb';
import { foreignResult } from '../src/model-format';
import {
  addShot,
  closeDb,
  deleteModel,
  getModel,
  hasModel,
  listModels,
  saveLayout,
  saveModel,
  countRooms,
  countShots,
  deleteProject,
  deleteRoom,
  deleteShots,
  newObject,
  withObjectMode,
  getProject,
  getRoom,
  lastSentAt,
  listAllRooms,
  listProjects,
  listRooms,
  listShots,
  markDriveSaved,
  newProject,
  newRoom,
  parseMeasure,
  pendingRequiredCount,
  saveProject,
  saveRoom,
  shotsPerSpot,
  addShots,
  applySyncPlan,
  onLocalChange,
  readLocalState,
  type Shot,
} from '../src/db';

function shot(roomId: string, takenAt: number): Shot {
  return {
    id: crypto.randomUUID(),
    roomId,
    blob: new Blob(['jpeg']),
    width: 3000,
    height: 4000,
    takenAt,
    headingDeg: 10,
    pitchDeg: 0,
    spot: 0,
    sharpness: 40,
    stepsSinceLast: 1,
    auto: true,
  };
}

afterEach(async () => {
  await closeDb();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('room-scanner');
    req.onsuccess = req.onerror = () => resolve();
  });
});

describe('measurements', () => {
  it.each([
    ['215', 215],
    ['215.5', 215.5],
    ['215,5', 215.5],
    ['', null],
    ['0', null],
    ['-3', null],
    ['abc', null],
    [null, null],
  ])('parseMeasure(%j) = %j', (raw, expected) => expect(parseMeasure(raw)).toBe(expected));

  it('starts with every required measurement pending', () => {
    const room = newRoom('p', ' Office ', ' 2 ');
    expect(room.name).toBe('Office');
    expect(room.floor).toBe('2');
    expect(room.measures.every((m) => m.valueCm === null)).toBe(true);
    expect(pendingRequiredCount(room)).toBe(3);
  });
});

const P = 'project-1';

describe('persistence', () => {
  it('saves and lists rooms, newest first', async () => {
    await saveRoom(newRoom(P, 'Old', '1', 'room', 1));
    await saveRoom(newRoom(P, 'New', '1', 'room', 2));
    expect((await listRooms(P)).map((r) => r.name)).toEqual(['New', 'Old']);
  });

  it('keeps shots per room, in capture order', async () => {
    const a = newRoom(P, 'A', '1');
    const b = newRoom(P, 'B', '1');
    await Promise.all([saveRoom(a), saveRoom(b)]);
    await addShot(shot(a.id, 3));
    await addShot(shot(a.id, 1));
    await addShot(shot(b.id, 2));
    expect((await listShots(a.id)).map((s) => s.takenAt)).toEqual([1, 3]);
    expect(await countShots(b.id)).toBe(1);
  });

  it('deletes a room together with its shots only', async () => {
    const a = newRoom(P, 'A', '1');
    const b = newRoom(P, 'B', '1');
    await Promise.all([saveRoom(a), saveRoom(b)]);
    await addShot(shot(a.id, 1));
    await addShot(shot(b.id, 1));
    await deleteRoom(a.id);
    expect(await getRoom(a.id)).toBeUndefined();
    expect(await countShots(a.id)).toBe(0);
    expect(await countShots(b.id)).toBe(1);
  });

  it('deletes the photos of one room and keeps the room', async () => {
    const a = newRoom(P, 'A', '1');
    const b = newRoom(P, 'B', '1');
    await Promise.all([saveRoom(a), saveRoom(b)]);
    await addShots([shot(a.id, 1), shot(a.id, 2), shot(b.id, 1)]);
    await deleteShots(a.id);
    expect(await getRoom(a.id)).toBeDefined();
    expect(await countShots(a.id)).toBe(0);
    expect(await countShots(b.id)).toBe(1);
  });
});

describe('projects', () => {
  it('creates a project with an optional location', () => {
    const here = { lat: 4.5981, lon: -74.076, accuracyM: 12 };
    expect(newProject(' House ', here)).toMatchObject({ name: 'House', location: here });
    expect(newProject('Office')).not.toHaveProperty('location');
  });

  it('lists projects newest first and rooms per project', async () => {
    const old = newProject('Old', undefined, 1);
    const recent = newProject('New', undefined, 2);
    await Promise.all([saveProject(old), saveProject(recent)]);
    await saveRoom(newRoom(old.id, 'A', '1'));
    await saveRoom(newRoom(recent.id, 'B', '1'));
    expect((await listProjects()).map((p) => p.name)).toEqual(['New', 'Old']);
    expect((await listRooms(old.id)).map((r) => r.name)).toEqual(['A']);
    expect(await countRooms(recent.id)).toBe(1);
  });

  it('deletes a project with its rooms and photos only', async () => {
    const gone = newProject('Gone');
    const kept = newProject('Kept');
    const a = newRoom(gone.id, 'A', '1');
    const b = newRoom(kept.id, 'B', '1');
    await Promise.all([saveProject(gone), saveProject(kept), saveRoom(a), saveRoom(b)]);
    await addShot(shot(a.id, 1));
    await addShot(shot(b.id, 1));
    await deleteProject(gone.id);
    expect(await getProject(gone.id)).toBeUndefined();
    expect(await getRoom(a.id)).toBeUndefined();
    expect(await countShots(a.id)).toBe(0);
    expect(await countShots(b.id)).toBe(1);
    expect(await getProject(kept.id)).toBeDefined();
  });

  it('moves spaces saved by version 1 into one unnamed project', async () => {
    const v1 = await openDB('room-scanner', 1, {
      upgrade(database) {
        database.createObjectStore('rooms', { keyPath: 'id' });
        database.createObjectStore('shots', { keyPath: 'id' }).createIndex('byRoom', 'roomId');
      },
    });
    await v1.put('rooms', { id: 'r1', name: 'Office', floor: '1', createdAt: 1, measures: [] });
    v1.close();

    const [project] = await listProjects();
    expect(project?.name).toBe('');
    expect((await listRooms(project!.id)).map((r) => r.id)).toEqual(['r1']);
  });

  it('creates no project when upgrading an empty database', async () => {
    const v1 = await openDB('room-scanner', 1, {
      upgrade(database) {
        database.createObjectStore('rooms', { keyPath: 'id' });
        database.createObjectStore('shots', { keyPath: 'id' }).createIndex('byRoom', 'roomId');
      },
    });
    v1.close();
    expect(await listProjects()).toEqual([]);
  });
});

describe('status inputs', () => {
  it('marks a space as saved to Drive without undoing edits made during the upload', async () => {
    const room = newRoom('p1', 'Living room', '1');
    await saveRoom(room);
    const startedWith = structuredClone(room); // what the upload screen held
    const edited = (await getRoom(room.id))!;
    edited.name = 'Living and dining room';
    edited.measures[0].valueCm = 215;
    await saveRoom(edited);

    await markDriveSaved(startedWith.id, 5000);
    const saved = (await getRoom(room.id))!;
    expect(saved).toMatchObject({ name: 'Living and dining room', driveSavedAt: 5000, updatedAt: 5000 });
    expect(saved.measures[0].valueCm).toBe(215);
  });

  it('does nothing when the space was deleted during the upload', async () => {
    await markDriveSaved('gone', 5000);
    expect(await getRoom('gone')).toBeUndefined();
  });

  it('stamps updatedAt when a space is saved', async () => {
    const room = newRoom('p1', 'Kitchen', '1');
    await saveRoom(room, 1234);
    expect((await getRoom(room.id))?.updatedAt).toBe(1234);
  });

  it('lists the spaces of every project', async () => {
    await saveRoom(newRoom('p1', 'A', '1'));
    await saveRoom(newRoom('p2', 'B', '1'));
    expect((await listAllRooms()).map((r) => r.name).sort()).toEqual(['A', 'B']);
  });

  it('counts photos per capture place without gaps', async () => {
    const room = newRoom('p1', 'Living room', '1');
    await saveRoom(room);
    await addShot({ ...shot(room.id, 1), spot: 0 });
    await addShot({ ...shot(room.id, 2), spot: 0 });
    await addShot({ ...shot(room.id, 3), spot: 2 });
    await addShot({ ...shot('other', 4), spot: 0 });
    expect(await shotsPerSpot(room.id)).toEqual([2, 0, 1]);
    expect(await shotsPerSpot('empty')).toEqual([]);
  });

  it.each([
    [{}, undefined],
    [{ driveSavedAt: 5 }, 5],
    [{ exportedAt: 7 }, 7],
    [{ driveSavedAt: 9, exportedAt: 7 }, 9],
  ])('lastSentAt(%j) = %s', (room, expected) => {
    expect(lastSentAt(room)).toBe(expected);
  });
});

describe('models', () => {
  const model = (roomId: string, receivedAt: number) => ({
    roomId,
    glb: new Blob(['glb']),
    result: foreignResult(roomId, 'x'),
    objects: [],
    walls: [],
    openings: [],
    receivedAt,
    source: 'engine' as const,
  });

  it('stores models by space, newest first, with the user layout', async () => {
    await saveModel(model('a', 1));
    await saveModel(model('b', 2));
    expect((await listModels()).map((m) => m.roomId)).toEqual(['b', 'a']);
    expect(await hasModel('a')).toBe(true);
    const box = { ...newBoxLike(), id: 'user-1' };
    await saveLayout('a', [box]);
    expect((await getModel('a'))?.objects).toEqual([box]);
    await saveLayout('gone', [box]); // no model: nothing happens
    expect(await hasModel('gone')).toBe(false);
    await deleteModel('a');
    expect(await hasModel('a')).toBe(false);
  });

  it('deletes a space’s model with the space and with its project', async () => {
    const room = newRoom('p1', 'Living room', '1');
    await saveRoom(room);
    await saveModel(model(room.id, 1));
    await deleteRoom(room.id);
    expect(await hasModel(room.id)).toBe(false);

    const project = newProject('House');
    await saveProject(project);
    const other = newRoom(project.id, 'Kitchen', '1');
    await saveRoom(other);
    await saveModel(model(other.id, 1));
    await deleteProject(project.id);
    expect(await hasModel(other.id)).toBe(false);
  });
});

function newBoxLike() {
  return {
    id: '',
    label: '',
    x: 0,
    z: 0,
    sx: 1,
    sy: 1,
    sz: 1,
    yawDeg: 0,
    status: 'ESTIMATED' as const,
    source: 'user' as const,
  };
}

describe('sync support', () => {
  it('stamps projects when saved and reports local changes', async () => {
    let changes = 0;
    const stop = onLocalChange(() => changes++);
    const project = newProject('House', undefined, 1);
    await saveProject(project, 42);
    expect((await getProject(project.id))?.updatedAt).toBe(42);
    await saveRoom(newRoom(project.id, 'Living room', '1'));
    stop();
    await saveProject(project);
    expect(changes).toBe(2);
  });

  it('remembers deleted spaces and projects', async () => {
    const project = newProject('House');
    await saveProject(project);
    const a = newRoom(project.id, 'Living room', '1');
    const b = newRoom(project.id, 'Kitchen', '1');
    await saveRoom(a);
    await saveRoom(b);
    await deleteRoom(a.id, 10);
    await deleteProject(project.id, 20);
    const { projects, rooms, deleted } = await readLocalState();
    expect(projects).toEqual([]);
    expect(rooms).toEqual([]);
    expect(deleted.sort((x, y) => x.deletedAt - y.deletedAt)).toEqual([
      { id: a.id, kind: 'room', deletedAt: 10 },
      expect.objectContaining({ kind: expect.any(String), deletedAt: 20 }),
      expect.objectContaining({ kind: expect.any(String), deletedAt: 20 }),
    ]);
  });

  it('applies a sync plan without stamping records again or reporting a change', async () => {
    const keep = newProject('House');
    await saveProject(keep, 5);
    const old = newRoom(keep.id, 'Vieja', '1');
    await saveRoom(old, 5);
    await addShots([shot(old.id, 1), shot(old.id, 2)]);
    let changes = 0;
    const stop = onLocalChange(() => changes++);
    const arriving = { ...newRoom(keep.id, 'Nueva', '2'), updatedAt: 7 };
    await applySyncPlan({
      putProjects: [{ ...keep, name: 'Lake House', updatedAt: 9 }],
      putRooms: [arriving],
      deleteProjects: [],
      deleteRooms: [old.id],
      deleted: [{ id: old.id, kind: 'room', deletedAt: 8 }],
    });
    stop();
    expect(changes).toBe(0);
    expect((await getProject(keep.id))?.name).toBe('Lake House');
    expect(await getRoom(arriving.id)).toEqual(arriving);
    expect(await getRoom(old.id)).toBeUndefined();
    expect(await countShots(old.id)).toBe(0);
  });

  it('keeps a record the user changed while the sync ran', async () => {
    const project = newProject('House');
    await saveProject(project, 5);
    const room = newRoom(project.id, 'Living room', '1');
    await saveRoom(room, 50);
    await applySyncPlan({
      putProjects: [],
      putRooms: [{ ...room, name: 'Old copy', updatedAt: 40 }],
      deleteProjects: [project.id],
      deleteRooms: [],
      deleted: [{ id: project.id, kind: 'project', deletedAt: 1 }],
    });
    expect((await getRoom(room.id))?.name).toBe('Living room');
    expect(await getProject(project.id)).toBeDefined();
  });
});

describe('scanning an object another way', () => {
  it('keeps the measurements taken and drops where an AR capture found it', () => {
    const hand = newObject('Matchbox', 1, 'hand');
    hand.measures = hand.measures.map((m) => ({ ...m, valueCm: m.key === 'objectLength' ? 4 : m.valueCm }));
    const switched = withObjectMode({ ...hand, arTarget: { point: [0, 0, 0], floorY: null } }, 'ar');
    expect(switched.objectMode).toBe('ar');
    expect(switched.arTarget).toBeUndefined();
    expect(switched.measures.find((m) => m.key === 'objectLength')?.valueCm).toBe(4);
    expect(switched.measures.every((m) => !m.required)).toBe(true);
    expect(switched.name).toBe('Matchbox');
  });
});

import { describe, expect, it } from 'vitest';
import type { Project, Room } from '../src/db';
import { OBJECT_LIBRARY_ID } from '../src/objects';
import {
  emptyLibrary,
  isEmptyPlan,
  LIBRARY_FORMAT,
  LIBRARY_VERSION,
  LibraryVersionError,
  mergeLibraries,
  parseLibrary,
  planLocal,
  sameLibrary,
  stampOf,
  syncOnce,
  toLibrary,
  type Library,
  type LocalPlan,
  type LocalState,
  type SyncRemote,
  type SyncStore,
  type Tombstone,
} from '../src/sync';

const project = (id: string, updatedAt: number, name = id): Project => ({ id, name, createdAt: 1, updatedAt });
const room = (id: string, projectId: string, updatedAt: number, name = id): Room => ({
  id,
  projectId,
  name,
  floor: '1',
  kind: 'room',
  createdAt: 1,
  updatedAt,
  measures: [{ key: 'height', required: true, valueCm: null }],
});
const gone = (id: string, kind: Tombstone['kind'], deletedAt: number): Tombstone => ({ id, kind, deletedAt });
const lib = (parts: Partial<Library>): Library => ({ ...emptyLibrary(), ...parts });
const ids = (records: { id: string }[]) => records.map((r) => r.id);

describe('stampOf', () => {
  it('uses updatedAt, or createdAt for records saved before it existed', () => {
    expect(stampOf({ createdAt: 1, updatedAt: 5 })).toBe(5);
    expect(stampOf({ createdAt: 3 })).toBe(3);
  });
});

describe('toLibrary', () => {
  it('leaves the location on the device and sorts by id', () => {
    const local: LocalState = {
      projects: [{ ...project('b', 2), location: { lat: 5.5, lon: -73.3, accuracyM: 10 } }, project('a', 2)],
      rooms: [],
      deleted: [],
    };
    const library = toLibrary(local);
    expect(ids(library.projects)).toEqual(['a', 'b']);
    expect(library.projects[1]).not.toHaveProperty('location');
    expect(local.projects[0].location).toBeDefined(); // input untouched
  });
});

describe('parseLibrary', () => {
  it('reads a library and skips malformed records', () => {
    const parsed = parseLibrary({
      format: LIBRARY_FORMAT,
      version: 1,
      projects: [project('p', 2), { id: 7 }, { ...project('q', 2), location: { lat: 1, lon: 1, accuracyM: 1 } }],
      rooms: [room('r', 'p', 2), { id: 'x' }],
      deleted: [gone('d', 'room', 3), gone('e', 'house' as 'room', 3)],
    });
    expect(ids(parsed.projects)).toEqual(['p', 'q']);
    expect(parsed.projects[1]).not.toHaveProperty('location');
    expect(ids(parsed.rooms)).toEqual(['r']);
    expect(ids(parsed.deleted)).toEqual(['d']);
  });

  it.each([null, 'text', [], { format: 'other' }])('treats %j as an empty library', (data) => {
    expect(parseLibrary(data)).toEqual(emptyLibrary());
  });

  it('refuses a library from a newer app', () => {
    expect(() => parseLibrary({ format: LIBRARY_FORMAT, version: LIBRARY_VERSION + 1 })).toThrow(LibraryVersionError);
  });
});

describe('mergeLibraries', () => {
  it('keeps scanned objects, which belong to the object library and no project', () => {
    const merged = mergeLibraries(lib({ rooms: [room('table', OBJECT_LIBRARY_ID, 1)] }), emptyLibrary());
    expect(ids(merged.rooms)).toEqual(['table']);
    expect(merged.projects).toEqual([]);
    expect(planLocal({ projects: [], rooms: [room('table', OBJECT_LIBRARY_ID, 1)], deleted: [] }, merged)).toEqual({
      putProjects: [],
      putRooms: [],
      deleteProjects: [],
      deleteRooms: [],
      deleted: [],
    });
  });

  it('deletes a scanned object everywhere once it is deleted on one device', () => {
    const merged = mergeLibraries(
      lib({ rooms: [room('table', OBJECT_LIBRARY_ID, 1)] }),
      lib({ deleted: [gone('table', 'room', 5)] }),
    );
    expect(merged.rooms).toEqual([]);
  });

  it('keeps records from both sides', () => {
    const merged = mergeLibraries(
      lib({ projects: [project('a', 1)], rooms: [room('ra', 'a', 1)] }),
      lib({ projects: [project('b', 1)], rooms: [room('rb', 'b', 1)] }),
    );
    expect(ids(merged.projects)).toEqual(['a', 'b']);
    expect(ids(merged.rooms)).toEqual(['ra', 'rb']);
  });

  it('keeps the copy changed last, whichever side it is on', () => {
    const older = lib({ projects: [project('p', 1)], rooms: [room('r', 'p', 1, 'Old')] });
    const newer = lib({ projects: [project('p', 1)], rooms: [room('r', 'p', 2, 'New')] });
    expect(mergeLibraries(older, newer).rooms[0].name).toBe('New');
    expect(mergeLibraries(newer, older).rooms[0].name).toBe('New');
  });

  it('breaks exact ties the same way on every device', () => {
    const a = lib({ projects: [project('p', 5, 'A')] });
    const b = lib({ projects: [project('p', 5, 'B')] });
    expect(mergeLibraries(a, b)).toEqual(mergeLibraries(b, a));
  });

  it('lets a deletion win over older copies', () => {
    const merged = mergeLibraries(
      lib({ projects: [project('p', 1)], rooms: [room('r', 'p', 1)] }),
      lib({ projects: [project('p', 1)], deleted: [gone('r', 'room', 5)] }),
    );
    expect(merged.rooms).toEqual([]);
    expect(merged.deleted).toEqual([gone('r', 'room', 5)]);
  });

  it('keeps a space changed after it was deleted elsewhere, and drops its tombstone', () => {
    const merged = mergeLibraries(
      lib({ projects: [project('p', 1)], rooms: [room('r', 'p', 9)] }),
      lib({ projects: [project('p', 1)], deleted: [gone('r', 'room', 5)] }),
    );
    expect(ids(merged.rooms)).toEqual(['r']);
    expect(merged.deleted).toEqual([]);
  });

  it('deletes a project with its spaces', () => {
    const merged = mergeLibraries(
      lib({ projects: [project('p', 1)], rooms: [room('r', 'p', 1)] }),
      lib({ deleted: [gone('p', 'project', 5), gone('r', 'room', 5)] }),
    );
    expect(merged.projects).toEqual([]);
    expect(merged.rooms).toEqual([]);
  });

  it('keeps a deleted project alive while one of its spaces changed after the deletion', () => {
    const merged = mergeLibraries(
      lib({ projects: [project('p', 1)], rooms: [room('new', 'p', 9)] }),
      lib({ deleted: [gone('p', 'project', 5)] }),
    );
    expect(ids(merged.projects)).toEqual(['p']);
    expect(ids(merged.rooms)).toEqual(['new']);
  });

  it('keeps the latest of two tombstones', () => {
    const merged = mergeLibraries(lib({ deleted: [gone('r', 'room', 3)] }), lib({ deleted: [gone('r', 'room', 7)] }));
    expect(merged.deleted).toEqual([gone('r', 'room', 7)]);
  });
});

describe('sameLibrary', () => {
  it('ignores the order of records and of keys', () => {
    const a = lib({ projects: [project('a', 1), project('b', 1)] });
    const b = lib({ projects: [{ updatedAt: 1, createdAt: 1, name: 'b', id: 'b' }, project('a', 1)] });
    expect(sameLibrary(a, b)).toBe(true);
    expect(sameLibrary(a, lib({ projects: [project('a', 1)] }))).toBe(false);
  });
});

describe('planLocal', () => {
  it('changes nothing when the device already has the merged records', () => {
    const local: LocalState = { projects: [project('p', 1)], rooms: [room('r', 'p', 1)], deleted: [] };
    expect(isEmptyPlan(planLocal(local, toLibrary(local)))).toBe(true);
  });

  it('adds new records, replaces older ones and deletes tombstoned ones', () => {
    const local: LocalState = {
      projects: [project('p', 1), project('gone', 1)],
      rooms: [room('r', 'p', 1, 'Old'), room('x', 'gone', 1)],
      deleted: [],
    };
    const merged = lib({
      projects: [project('p', 1), project('q', 2)],
      rooms: [room('r', 'p', 2, 'New'), room('s', 'q', 2)],
      deleted: [gone('gone', 'project', 3), gone('x', 'room', 3)],
    });
    const plan = planLocal(local, merged);
    expect(ids(plan.putProjects)).toEqual(['q']);
    expect(plan.putRooms.map((r) => r.name)).toEqual(['New', 's']);
    expect(plan.deleteProjects).toEqual(['gone']);
    expect(plan.deleteRooms).toEqual(['x']);
    expect(plan.deleted).toHaveLength(2);
  });

  it("keeps this device's location when a renamed project arrives", () => {
    const location = { lat: 5.5, lon: -73.3, accuracyM: 10 };
    const local: LocalState = { projects: [{ ...project('p', 1, 'House'), location }], rooms: [], deleted: [] };
    const plan = planLocal(local, lib({ projects: [project('p', 2, 'Lake House')] }));
    expect(plan.putProjects).toEqual([{ ...project('p', 2, 'Lake House'), location }]);
  });

  it('does not rewrite a project only because it has a location here', () => {
    const local: LocalState = {
      projects: [{ ...project('p', 1), location: { lat: 1, lon: 1, accuracyM: 1 } }],
      rooms: [],
      deleted: [],
    };
    expect(isEmptyPlan(planLocal(local, toLibrary(local)))).toBe(true);
  });
});

/** A device with its records in memory, applied the way `applySyncPlan` does. */
function device(initial: Partial<LocalState> = {}): SyncStore & { state: LocalState } {
  const state: LocalState = { projects: [], rooms: [], deleted: [], ...initial };
  return {
    state,
    read: async () => structuredClone(state),
    apply: async (plan: LocalPlan) => {
      const roomsGone = new Set([
        ...plan.deleteRooms,
        ...state.rooms.filter((r) => plan.deleteProjects.includes(r.projectId)).map((r) => r.id),
      ]);
      const upsert = <T extends { id: string }>(list: T[], items: T[]) => [
        ...list.filter((x) => !items.some((i) => i.id === x.id)),
        ...items,
      ];
      state.projects = upsert(
        state.projects.filter((p) => !plan.deleteProjects.includes(p.id)),
        plan.putProjects,
      );
      state.rooms = upsert(
        state.rooms.filter((r) => !roomsGone.has(r.id)),
        plan.putRooms,
      );
      state.deleted = upsert(state.deleted, plan.deleted);
    },
  };
}

/** The library file in Drive, in memory; counts writes. */
function drive(initial?: unknown): SyncRemote & { file: unknown; writes: number } {
  const remote = {
    file: initial,
    writes: 0,
    findLibrary: async () => (remote.file === undefined ? null : 'lib'),
    readLibrary: async () => structuredClone(remote.file),
    writeLibrary: async (data: Library) => {
      remote.file = structuredClone(data);
      remote.writes++;
      return 'lib';
    },
  };
  return remote;
}

describe('syncOnce', () => {
  it('creates the library on the first sync', async () => {
    const phone = device({ projects: [project('p', 1)] });
    const remote = drive();
    expect(await syncOnce(phone, remote)).toEqual({ changedLocal: false, wroteRemote: true });
    expect(ids((remote.file as Library).projects)).toEqual(['p']);
  });

  it('brings the phone projects to a new PC, then does nothing more', async () => {
    const phone = device({ projects: [project('p', 1)], rooms: [room('r', 'p', 2)] });
    const pc = device();
    const remote = drive();
    await syncOnce(phone, remote);
    expect(await syncOnce(pc, remote)).toEqual({ changedLocal: true, wroteRemote: false });
    expect(ids(pc.state.rooms)).toEqual(['r']);
    expect(await syncOnce(pc, remote)).toEqual({ changedLocal: false, wroteRemote: false });
    expect(remote.writes).toBe(1);
  });

  it('carries a deletion from one device to the other', async () => {
    const phone = device({ projects: [project('p', 1)], rooms: [room('r', 'p', 1)] });
    const pc = device();
    const remote = drive();
    await syncOnce(phone, remote);
    await syncOnce(pc, remote);

    phone.state.rooms = [];
    phone.state.deleted = [gone('r', 'room', 10)];
    await syncOnce(phone, remote);
    await syncOnce(pc, remote);
    expect(pc.state.rooms).toEqual([]);
    expect(pc.state.deleted).toEqual([gone('r', 'room', 10)]);
  });

  it('merges edits made on two devices while apart', async () => {
    const phone = device({ projects: [project('p', 1)], rooms: [room('r', 'p', 1)] });
    const pc = device();
    const remote = drive();
    await syncOnce(phone, remote);
    await syncOnce(pc, remote);

    phone.state.rooms = [room('r', 'p', 5, 'Kitchen')];
    pc.state.rooms.push(room('s', 'p', 6, 'Office'));
    await syncOnce(phone, remote);
    await syncOnce(pc, remote);
    await syncOnce(phone, remote);
    const names = (d: typeof phone) => d.state.rooms.map((r) => r.name).sort();
    expect(names(phone)).toEqual(['Kitchen', 'Office']);
    expect(names(pc)).toEqual(['Kitchen', 'Office']);
  });

  it('never overwrites a library written by a newer app', async () => {
    const remote = drive({ format: LIBRARY_FORMAT, version: LIBRARY_VERSION + 1 });
    await expect(syncOnce(device({ projects: [project('p', 1)] }), remote)).rejects.toThrow(LibraryVersionError);
    expect(remote.writes).toBe(0);
  });
});

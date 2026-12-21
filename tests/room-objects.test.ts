import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/hull';
import { backToWall, findObjects, mergePatches, wallTurns, type ObjectEvidence } from '../src/room-objects';

/**
 * A made-up 5 × 4 m room (model frame: floor at y = 0), with its furniture given as the AR hits
 * on level tops and the triangulated points a walk would leave on it.
 */
const ROOM: [number, number][] = [
  [0, 0],
  [5, 0],
  [5, 4],
  [0, 4],
];
const UP: Vec3 = [0, 1, 0];

/** Hits every 4 cm on a level top from (x0, z0) to (x1, z1), at height y. */
function top(x0: number, z0: number, x1: number, z1: number, y: number): { p: Vec3; n: Vec3 }[] {
  const hits: { p: Vec3; n: Vec3 }[] = [];
  for (let x = x0 + 0.02; x < x1; x += 0.04)
    for (let z = z0 + 0.02; z < z1; z += 0.04) hits.push({ p: [x, y, z], n: UP });
  return hits;
}

/** Points every 5 cm on an upright face along x at depth z, from y0 to y1. */
function face(x0: number, x1: number, z: number, y0: number, y1: number): number[] {
  const out: number[] = [];
  for (let x = x0 + 0.025; x < x1; x += 0.05) for (let y = y0; y <= y1; y += 0.05) out.push(x, y, z);
  return out;
}

const evidence = (tops: { p: Vec3; n: Vec3 }[], points: number[] = [], outline = ROOM): ObjectEvidence => ({
  tops,
  points: new Float32Array(points),
  outline,
  heightM: 2.5,
});

describe('finding the objects of a walked room', () => {
  it('makes a box of a table top, from the floor up to it', () => {
    const [table] = findObjects(evidence(top(1.4, 1.6, 2.6, 2.4, 0.75)));
    expect(table).toMatchObject({ id: 'obj-1', status: 'ESTIMATED', source: 'detected', yawDeg: 0 });
    expect(table.sx).toBeCloseTo(1.2, 1);
    expect(table.sz).toBeCloseTo(0.8, 1);
    expect(table.sy).toBeCloseTo(0.75, 2);
    expect(table.x).toBeCloseTo(2, 1);
    expect(table.z).toBeCloseTo(2, 1);
  });

  it('keeps a sofa’s seat and its back as one object, as high as its back', () => {
    // The seat at 45 cm, the top of the back at 85 cm just behind it, clear of the wall at z = 4.
    const found = findObjects(evidence([...top(1.5, 3.0, 3.5, 3.6, 0.45), ...top(1.5, 3.6, 3.5, 3.75, 0.85)]));
    expect(found).toHaveLength(1);
    expect(found[0].sx).toBeCloseTo(2, 1);
    expect(found[0].sz).toBeCloseTo(0.75, 1);
    expect(found[0].sy).toBeCloseTo(0.85, 2);
  });

  it('keeps two objects apart when they only touch', () => {
    // A table and a low cabinet a hand apart: different heights, no overlap.
    const found = findObjects(evidence([...top(1, 1, 2, 2, 0.75), ...top(2.3, 1, 3, 1.5, 0.5)]));
    expect(found).toHaveLength(2);
  });

  it('finds a wardrobe from the points on its doors, and runs it back to the wall behind', () => {
    // A 1.6 m wide wardrobe, 2 m high, its doors 60 cm in front of the wall at z = 0.
    const doors = [...face(1, 2.6, 0.6, 0.2, 2.0), ...face(1, 2.6, 0.62, 0.2, 2.0)];
    const [wardrobe] = findObjects(evidence([], doors));
    expect(wardrobe.sy).toBeGreaterThan(1.8);
    expect(Math.max(wardrobe.sx, wardrobe.sz)).toBeCloseTo(1.6, 1);
    // From the wall to its doors.
    expect(Math.min(wardrobe.sx, wardrobe.sz)).toBeCloseTo(0.65, 1);
    expect(wardrobe.z).toBeCloseTo(0.33, 1);
  });

  it('turns a box to the walls of a room that is not square to the axes', () => {
    const turn = (deg: number) => {
      const a = (deg * Math.PI) / 180;
      return ([x, z]: [number, number]): [number, number] => [
        x * Math.cos(a) - z * Math.sin(a),
        x * Math.sin(a) + z * Math.cos(a),
      ];
    };
    const room = ROOM.map(turn(30));
    const hits = top(1.4, 1.6, 2.6, 2.4, 0.75).map(({ p, n }) => {
      const [x, z] = turn(30)([p[0], p[2]]);
      return { p: [x, p[1], z] as Vec3, n };
    });
    const [table] = findObjects(evidence(hits, [], room));
    expect(table.yawDeg).toBeCloseTo(30, 0);
    expect(Math.max(table.sx, table.sz)).toBeCloseTo(1.2, 1);
    expect(Math.min(table.sx, table.sz)).toBeCloseTo(0.8, 1);
  });

  it('ignores the floor, the walls, the ceiling and scattered points', () => {
    const noise: number[] = [];
    // A point here and there in the room, one per half meter: no cell gathers enough.
    for (let x = 0.3; x < 4.8; x += 0.5)
      for (let z = 0.3; z < 3.8; z += 0.5) noise.push(x, 1 + ((x * 7 + z * 3) % 1), z);
    const floor = face(1, 3, 2, 0, 0.1);
    const wall = face(1, 3, 0.05, 0.3, 2);
    const ceiling = face(1, 3, 2, 2.42, 2.5);
    const found = findObjects(evidence([], [...noise, ...floor, ...wall, ...ceiling]));
    expect(found).toEqual([]);
    // Hits on a wall's face (facing sideways) or on the floor are no tops either.
    expect(findObjects(evidence(top(1, 1, 2, 2, 0.05)))).toEqual([]);
    expect(findObjects(evidence(top(1, 1, 2, 2, 0.75).map(({ p }) => ({ p, n: [1, 0, 0] as Vec3 }))))).toEqual([]);
  });
});

describe('the pieces of the object finder', () => {
  it('folds the walls’ directions into a quarter turn, once each', () => {
    expect(wallTurns(ROOM)).toEqual([0]);
    expect(wallTurns([])).toEqual([0]);
  });

  it('merges patches that overlap, and only those', () => {
    const cells = (from: number, to: number) =>
      new Set(Array.from({ length: to - from }, (_, i) => (from + i) * 100003));
    const merged = mergePatches([
      { cells: cells(0, 10), samples: [], height: 0.5 },
      { cells: cells(5, 12), samples: [], height: 0.9 },
      { cells: cells(40, 50), samples: [], height: 0.7 },
    ]);
    expect(merged.map((p) => [p.cells.size, p.height]).sort()).toEqual([
      [10, 0.7],
      [12, 0.9],
    ]);
  });

  it('runs only a tall thin box back to a wall close behind it', () => {
    const base = { label: '', yawDeg: 0, status: 'ESTIMATED' as const, source: 'detected' as const };
    const low = { ...base, x: 2, z: 0.6, sx: 1.6, sy: 0.8, sz: 0.1 };
    expect(backToWall(low, ROOM)).toEqual(low);
    const far = { ...base, x: 2, z: 2, sx: 1.6, sy: 2, sz: 0.1 };
    expect(backToWall(far, ROOM)).toEqual(far);
    expect(backToWall({ ...base, x: 2, z: 0.6, sx: 1.6, sy: 2, sz: 0.1 }, ROOM)).toMatchObject({ sz: 0.65, z: 0.33 });
  });
});

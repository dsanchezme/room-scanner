import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/hull';
import type { SurfaceHit } from '../src/surface';
import { findCorners, findWalls, FINDER, snapCorner, WallHits, type FoundCorner } from '../src/wall-finder';

const FLOOR_Y = -1.4;

/** A small seeded generator, so the made-up hits are the same on every run. */
function noise(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648 - 0.5;
  };
}

/**
 * Hits on an upright face from (x0, z0) to (x1, z1), facing `normal`, from 30 cm up to `topM`
 * above the floor: every 5 cm along and 10 cm up, a centimeter or so off and the normal a few
 * degrees off, as ARCore's would be.
 */
function face(
  [x0, z0]: [number, number],
  [x1, z1]: [number, number],
  normal: [number, number],
  topM = 2.4,
  seed = 7,
): SurfaceHit[] {
  const rand = noise(seed);
  const length = Math.hypot(x1 - x0, z1 - z0);
  const hits: SurfaceHit[] = [];
  for (let u = 0.025; u < length; u += 0.05) {
    for (let h = 0.35; h <= topM; h += 0.1) {
      const k = u / length;
      const tilt = rand() * 0.15;
      hits.push({
        p: [x0 + (x1 - x0) * k + rand() * 0.02, FLOOR_Y + h, z0 + (z1 - z0) * k + rand() * 0.02],
        n: [normal[0] - normal[1] * tilt, rand() * 0.1, normal[1] + normal[0] * tilt],
      });
    }
  }
  return hits;
}

/** A 4 × 3 m room's four walls, normals facing in. */
function room(): SurfaceHit[] {
  return [
    ...face([0, 0], [4, 0], [0, 1], 2.4, 1),
    ...face([4, 0], [4, 3], [-1, 0], 2.4, 2),
    ...face([4, 3], [0, 3], [0, -1], 2.4, 3),
    ...face([0, 3], [0, 0], [1, 0], 2.4, 4),
  ];
}

function cornersOf(hits: SurfaceHit[]): FoundCorner[] {
  const kept = new WallHits();
  kept.add(hits, FLOOR_Y);
  const walls = findWalls(kept.points(), FLOOR_Y);
  return findCorners(walls, FLOOR_Y);
}

function expectCornerAt(corners: readonly FoundCorner[], x: number, z: number, withinM = 0.04) {
  const near = snapCorner([x, FLOOR_Y, z], corners);
  expect(near, `a corner at (${x}, ${z})`).not.toBeNull();
  expect(Math.hypot(near!.point[0] - x, near!.point[2] - z)).toBeLessThan(withinM);
  expect(near!.point[1]).toBe(FLOOR_Y);
}

describe('WallHits', () => {
  it('keeps hits on upright surfaces above the floor, one per cell', () => {
    const kept = new WallHits();
    const wall: SurfaceHit = { p: [1, FLOOR_Y + 1, 0], n: [0, 0, 1] };
    kept.add(
      [
        wall,
        { p: [1.01, FLOOR_Y + 1.01, 0.01], n: [0, 0, 1] }, // the same cell
        { p: [1, FLOOR_Y, 1], n: [0, 1, 0] }, // the floor
        { p: [1, FLOOR_Y + 0.75, 1], n: [0, 1, 0] }, // a table's top
        { p: [1, FLOOR_Y + 0.1, 0], n: [0, 0, 1] }, // a skirting board
      ],
      FLOOR_Y,
    );
    expect(kept.size).toBe(1);
    expect(kept.points()[0]).toMatchObject({ x: 1.01, nx: 0, nz: 1 });
  });

  it('drops the oldest cells past its limit', () => {
    const kept = new WallHits({ ...FINDER, maxHits: 3 });
    kept.add(
      [0, 1, 2, 3].map((i): SurfaceHit => ({ p: [i, FLOOR_Y + 1, 0], n: [0, 0, 1] })),
      FLOOR_Y,
    );
    expect(kept.points().map((p) => p.x)).toEqual([1, 2, 3]);
  });
});

describe('findWalls', () => {
  it('finds the four walls of a room, facing in', () => {
    const kept = new WallHits();
    kept.add(room(), FLOOR_Y);
    const walls = findWalls(kept.points(), FLOOR_Y);
    expect(walls).toHaveLength(4);
    for (const w of walls) {
      expect(w.to - w.from).toBeGreaterThan(2.8);
      // Each normal faces the middle of the room.
      const toMiddle = (2 - w.at[0]) * w.normal[0] + (1.5 - w.at[1]) * w.normal[1];
      expect(toMiddle).toBeGreaterThan(0);
    }
  });

  it('leaves out low furniture, the floor and tables', () => {
    const kept = new WallHits();
    const floorAndTable: SurfaceHit[] = [];
    for (let x = 0.5; x < 3.5; x += 0.05) {
      for (let z = 0.5; z < 2.5; z += 0.05) {
        floorAndTable.push({ p: [x, FLOOR_Y, z], n: [0, 1, 0] });
        if (x > 1 && x < 2 && z > 1 && z < 1.8) floorAndTable.push({ p: [x, FLOOR_Y + 0.75, z], n: [0, 1, 0] });
      }
    }
    // A sofa's back, 90 cm high, across the room.
    kept.add([...floorAndTable, ...face([1, 2], [3, 2], [0, -1], 0.9)], FLOOR_Y);
    expect(findWalls(kept.points(), FLOOR_Y)).toEqual([]);
  });
});

describe('findCorners', () => {
  it('finds the four corners of a room', () => {
    const corners = cornersOf(room());
    expect(corners).toHaveLength(4);
    for (const [x, z] of [
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ]) {
      expectCornerAt(corners, x, z);
    }
  });

  it('finds a corner a wardrobe hides, from the two walls running on behind it', () => {
    // A 1 m wide, 60 cm deep, 2.1 m tall wardrobe in the corner at (4, 3): the walls behind it are not seen.
    const hits = [
      ...face([0, 0], [4, 0], [0, 1], 2.4, 1),
      ...face([4, 0], [4, 2.4], [-1, 0], 2.4, 2),
      ...face([3, 3], [0, 3], [0, -1], 2.4, 3),
      ...face([0, 3], [0, 0], [1, 0], 2.4, 4),
      ...face([4, 2.4], [3, 2.4], [0, -1], 2.1, 5),
      ...face([3, 2.4], [3, 3], [-1, 0], 2.1, 6),
    ];
    const corners = cornersOf(hits);
    // Aiming at the floor where the hidden corner is takes it, not the wardrobe's own corners.
    expectCornerAt(corners, 4, 3, 0.05);
    expect(snapCorner([3.9, FLOOR_Y, 2.9], corners)!.point[2]).toBeCloseTo(3, 1);
  });

  it('steps round a column in a corner', () => {
    // A 40 × 40 cm column in the corner at (0, 0).
    const hits = [
      ...face([0.4, 0], [4, 0], [0, 1], 2.4, 1),
      ...face([4, 0], [4, 3], [-1, 0], 2.4, 2),
      ...face([4, 3], [0, 3], [0, -1], 2.4, 3),
      ...face([0, 3], [0, 0.4], [1, 0], 2.4, 4),
      ...face([0.4, 0], [0.4, 0.4], [1, 0], 2.4, 5),
      ...face([0.4, 0.4], [0, 0.4], [0, 1], 2.4, 6),
    ];
    const corners = cornersOf(hits);
    for (const [x, z] of [
      [0, 0.4],
      [0.4, 0.4],
      [0.4, 0],
    ]) {
      expectCornerAt(corners, x, z);
    }
  });

  it('finds no corner between walls near parallel or far apart', () => {
    const hits = [...face([0, 0], [2, 0], [0, 1], 2.4, 1), ...face([5, 0.3], [7, 0.4], [0, 1], 2.4, 2)];
    expect(cornersOf(hits)).toEqual([]);
  });
});

describe('snapCorner', () => {
  const corners: FoundCorner[] = [
    { point: [0, FLOOR_Y, 0], walls: [0, 1] },
    { point: [1, FLOOR_Y, 0], walls: [1, 2] },
  ];

  it('takes the nearest corner within reach of the aim', () => {
    const aim: Vec3 = [0.8, FLOOR_Y, 0.1];
    expect(snapCorner(aim, corners)).toBe(corners[1]);
  });

  it('takes none when the aim is not near one', () => {
    expect(snapCorner([0.5, FLOOR_Y, 0], corners)).toBeNull();
  });
});

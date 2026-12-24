import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import { PHOTO_DEPTH, type ValueMap } from '../src/photo-depth';
import {
  ceilingByAlignment,
  ceilingFromCreases,
  findRoomCorners,
  findWallLines,
  foundTrace,
  outlineFromWalls,
  photoCreases,
  pickPhotos,
  squareUp,
  depthInputSize,
  walkFloor,
  type WallLine,
  type WallSample,
} from '../src/room-corners';

/**
 * A made-up room, 4.2 × 3.4 m and 2.5 m high, centered on the origin, with a 2.2 m wardrobe hiding
 * one corner and a sofa against a wall: the corner behind the wardrobe and the
 * wall behind the sofa must still be found.
 */
const ROOM = { x: 2.1, z: 1.7, height: 2.5 };
interface Box {
  min: Vec3;
  max: Vec3;
}
const WARDROBE: Box = { min: [1.5, 0, -1.7], max: [2.1, 2.2, -0.7] };
const SOFA: Box = { min: [-1.5, 0, 0.85], max: [0.5, 0.8, 1.7] };
const CORNERS_TRUE: [number, number][] = [
  [2.1, -1.7],
  [2.1, 1.7],
  [-2.1, 1.7],
  [-2.1, -1.7],
];
const CAMERA_Y = 1.4;
const PROJECTION = [3.3, 0, 0, 0, 0, 1.48, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0];

/** A camera at `at` (x z), `CAMERA_Y` high, looking towards `headingDeg` (0 is −Z), tilted by `pitchDeg`. */
function camera(at: [number, number], headingDeg: number, pitchDeg: number): ArPlace {
  const h = (headingDeg * Math.PI) / 180;
  const p = (pitchDeg * Math.PI) / 180;
  const f: Vec3 = [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
  const x: Vec3 = [Math.cos(h), 0, Math.sin(h)];
  const z: Vec3 = [-f[0], -f[1], -f[2]];
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return { view: [...x, 0, ...y, 0, ...z, 0, at[0], CAMERA_Y, at[1], 1], projection: PROJECTION };
}

/** How far along a ray it enters a box, or Infinity. */
function enter(o: Vec3, d: Vec3, box: Box): number {
  let near = -Infinity;
  let far = Infinity;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-12) {
      if (o[k] < box.min[k] || o[k] > box.max[k]) return Infinity;
      continue;
    }
    const a = (box.min[k] - o[k]) / d[k];
    const b = (box.max[k] - o[k]) / d[k];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far && near > 0 ? near : Infinity;
}

/** The depth model's map of a photo: inverse depth with an unknown scale and shift, and a little noise. */
function modelMap(place: ArPlace, furniture: readonly Box[], seed = 5): ValueMap {
  const { inputWidth: width, inputHeight: height } = PHOTO_DEPTH;
  const data = new Float32Array(width * height);
  const m = place.view;
  const o: Vec3 = [m[12], m[13], m[14]];
  let s = seed;
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const dc: Vec3 = [(2 * (i + 0.5)) / width - 1, 1 - (2 * (j + 0.5)) / height, -1];
      dc[0] /= PROJECTION[0];
      dc[1] /= PROJECTION[5];
      const d: Vec3 = [
        m[0] * dc[0] + m[4] * dc[1] + m[8] * dc[2],
        m[1] * dc[0] + m[5] * dc[1] + m[9] * dc[2],
        m[2] * dc[0] + m[6] * dc[1] + m[10] * dc[2],
      ];
      // Inside the room: the first of its walls, floor or ceiling the ray leaves through.
      let t = Infinity;
      const bounds: [number, number][] = [
        [-ROOM.x, ROOM.x],
        [0, ROOM.height],
        [-ROOM.z, ROOM.z],
      ];
      for (let k = 0; k < 3; k++) {
        if (d[k] > 0) t = Math.min(t, (bounds[k][1] - o[k]) / d[k]);
        if (d[k] < 0) t = Math.min(t, (bounds[k][0] - o[k]) / d[k]);
      }
      for (const box of furniture) t = Math.min(t, enter(o, d, box));
      // Depth along the camera's axis (dc has z = −1).
      s = (s * 16807) % 2147483647;
      data[j * width + i] = 2.2 / t + 0.6 + 0.002 * (s / 2147483647 - 0.5);
    }
  }
  return { data, width, height };
}

/** A walk: round a small loop, looking across the room and out at the walls, tilted a little down. */
function walk(): ArPlace[] {
  const places: ArPlace[] = [];
  for (let k = 0; k < 36; k++) {
    const phi = (k * 10 * Math.PI) / 180;
    const at: [number, number] = [0.8 * Math.cos(phi), 0.6 * Math.sin(phi)];
    // Across: towards the far side of the room from where the camera stands.
    const across = (Math.atan2(-at[0], at[1]) * 180) / Math.PI;
    places.push(camera(at, k % 2 ? across : across + 180 + 15, [-14, -2, 8][k % 3]));
  }
  return places;
}

/** How far the nearest found corner is from each true one (meters). */
function cornerErrors(found: readonly [number, number][]): number[] {
  return CORNERS_TRUE.map((c) => Math.min(...found.map((f) => Math.hypot(f[0] - c[0], f[1] - c[1]))));
}

describe('room corners from photos', () => {
  const places = walk();
  const creases = places.map((place, shot) => photoCreases(modelMap(place, [WARDROBE, SOFA], shot + 3), place, shot));

  it('finds the ceiling from columns that show both creases', () => {
    expect(ceilingFromCreases(creases, 0)).toBeCloseTo(ROOM.height, 1);
    expect(ceilingByAlignment(creases, 0)).toBeCloseTo(ROOM.height, 1);
  });

  it('finds the four corners, the one behind the wardrobe and the wall behind the sofa included', () => {
    const search = findRoomCorners({
      creases,
      floorY: 0,
      ceilingY: null,
      cameras: places.map((p) => [p.view[12], p.view[13], p.view[14]] as Vec3),
    });
    const room = search.room!;
    expect(room).not.toBeNull();
    expect(room.corners).toHaveLength(4);
    for (const error of cornerErrors(room.corners)) expect(error).toBeLessThan(0.08);
    expect(search.ceilingY!).toBeCloseTo(ROOM.height, 1);
    expect(search.walls).toBeGreaterThanOrEqual(4);
    const trace = foundTrace(room, 0, search.ceilingY);
    expect(trace.corners.every((c) => c[1] === 0)).toBe(true);
    expect(trace.openingsMarked).toBe(false);
  });

  it('gives no room from a walk that saw nothing', () => {
    const search = findRoomCorners({
      creases: [],
      floorY: 0,
      ceilingY: null,
      cameras: places.map(() => [0, 1.4, 0] as Vec3),
    });
    expect(search).toMatchObject({ room: null, samples: 0, walls: 0 });
  });
});

describe('walk floor and picture size', () => {
  it('takes the floor from the hits facing up, and keeps the shape of a photo for the model', () => {
    const up = (y: number) => ({ p: [0, y, -1] as Vec3, n: [0, 1, 0] as Vec3 });
    const place = camera([0, 0], 0, -10);
    expect(
      walkFloor([
        { place, hits: [0, 0.01, -0.01, 0.005, -0.005, 0].map(up) },
        { place: null, hits: null },
      ]),
    ).toBeCloseTo(0, 2);
    expect(walkFloor([{ place, hits: [] }])).toBeNull();
    expect(depthInputSize(864, 1920)).toEqual({ width: 252, height: 560 });
    expect(depthInputSize(480, 640)).toEqual({ width: 420, height: 560 });
  });
});

describe('picking photos', () => {
  it('takes per heading the photos tilted closest to a little down and a little up, none looking at the floor', () => {
    const places = [
      camera([0, 0], 0, -80),
      camera([0, 0], 2, -40),
      camera([0, 0], 4, -14),
      camera([0, 0], 95, 0),
      null,
      camera([0, 0], 3, -30),
      camera([0, 0], 5, 12),
    ];
    expect(pickPhotos(places)).toEqual([2, 3, 6]);
  });
});

describe('walls and outline', () => {
  /** Samples along a wall from a to b, seen from `from`. */
  const along = (
    a: [number, number],
    b: [number, number],
    from: [number, number],
    n: number,
    kind: WallSample['kind'] = 'foot',
  ) =>
    Array.from({ length: n }, (_, i): WallSample => {
      const s = (i + 0.5) / n;
      return { p: [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])], from, shot: i % 3, kind };
    });

  it('finds lines seen from the room, and squares nearly square ones', () => {
    const samples = [...along([-2, -1.5], [2, -1.5], [0, 0], 30), ...along([2, -1.5], [2.05, 1.5], [0, 0], 30)];
    const walls = findWallLines(samples);
    expect(walls).toHaveLength(2);
    const dots = walls[0].dir[0] * walls[1].dir[0] + walls[0].dir[1] * walls[1].dir[1];
    expect(Math.abs(dots)).toBeLessThan(1e-9);
    // Seen from the middle, the normals face it.
    for (const w of walls) expect(-(w.at[0] * w.normal[0] + w.at[1] * w.normal[1])).toBeGreaterThan(0);
  });

  it('keeps a wall that is far from square to the others', () => {
    const tilted: WallLine = {
      at: [0, 0],
      dir: [Math.cos(0.5), Math.sin(0.5)],
      normal: [-Math.sin(0.5), Math.cos(0.5)],
      from: -1,
      to: 1,
      points: 5,
      tops: 0,
    };
    const straight: WallLine = { ...tilted, dir: [1, 0], normal: [0, 1], points: 50 };
    expect(squareUp([straight, tilted])[1].dir[0]).toBeCloseTo(Math.cos(0.5), 9);
  });

  it('takes the wall whose top was seen over a sofa in front of it, and needs three walls', () => {
    const wall = (at: [number, number], dir: [number, number], tops: number, from = -2, to = 2): WallLine => ({
      at,
      dir,
      normal: [-dir[1], dir[0]],
      from,
      to,
      points: 30,
      tops,
    });
    const walls = [
      wall([0, -1.5], [1, 0], 10),
      wall([2, 0], [0, 1], 10),
      wall([0, 1.5], [-1, 0], 10),
      wall([-2, 0], [0, -1], 10),
      wall([0, 0.8], [-1, 0], 0, -1, 1), // a sofa's foot, no top
    ];
    const room = outlineFromWalls(walls, [0, 0])!;
    expect(room.corners).toHaveLength(4);
    for (const error of cornerErrors(room.corners.map(([x, z]) => [(x * 2.1) / 2, (z * 1.7) / 1.5]))) {
      expect(error).toBeLessThan(1e-6);
    }
    expect(room.seenShare).toBeCloseTo(1, 6);
    expect(outlineFromWalls(walls.slice(0, 2), [0, 0])).toBeNull();

    // A wall seen nowhere: its neighbors' ends are joined across the gap.
    const three = outlineFromWalls([walls[0], walls[1], walls[2]], [0, 0])!;
    expect(three.corners).toHaveLength(4);
    const missing = three.corners.filter(([x]) => x < 0);
    expect(missing.map(([x, z]) => [x, Math.abs(z)])).toEqual([
      [-2, 1.5],
      [-2, 1.5],
    ]);
    expect(three.seenShare).toBeLessThan(1);
  });
});

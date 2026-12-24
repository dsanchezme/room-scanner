import { describe, expect, it } from 'vitest';
import { project, type Vec3 } from '../src/hull';
import {
  addPoints,
  cameraAtSize,
  compareWithTape,
  groupPhotos,
  measureRoom,
  modelSize,
  photoPairs,
  readWalk,
  solveScales,
  sureDepth,
  thinned,
  WalkError,
  type Match,
  type WalkPhoto,
} from '../src/multi-view';
import type { PhotoCamera } from '../src/photo-camera';

/** A made-up 4.2 × 3.4 × 2.5 m room, turned 23° in the AR session, floor at y = −1.4. */
const ROOM: Vec3 = [4.2, 2.5, 3.4];
const TURN = (23 * Math.PI) / 180;
const [COS, SIN] = [Math.cos(TURN), Math.sin(TURN)];
const toSession = ([x, y, z]: Vec3): Vec3 => [COS * x + SIN * z, y - 1.4, -SIN * x + COS * z];
const toRoom = ([x, y, z]: Vec3): Vec3 => [COS * x - SIN * z, y + 1.4, SIN * x + COS * z];

const PHOTO = { width: 864, height: 1920 };
/** The size of the model's own maps: thinning needs as many points as a real walk gives. */
const MAP = { width: 252, height: 560 };

/** A level or tilted camera at `eye` (room), looking along a heading of the session. */
function cameraAt(eye: Vec3, headingDeg: number, pitchDeg: number): PhotoCamera {
  const [h, p] = [headingDeg, pitchDeg].map((v) => (v * Math.PI) / 180);
  const forward: Vec3 = [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
  const right: Vec3 = [Math.cos(h), 0, Math.sin(h)];
  const down: Vec3 = [Math.sin(h) * Math.sin(p), -Math.cos(p), -Math.cos(h) * Math.sin(p)];
  const rotation = [...right, ...down, ...forward] as PhotoCamera['rotation'];
  return { source: 'ar', rotation, center: toSession(eye), fx: 1500, fy: 1500, cx: 432, cy: 960 };
}

/** The room's true depth map from a camera, divided by the scale the model would hide. */
function depthMap(camera: PhotoCamera, scale: number) {
  const { rotation: r, center, fx, fy, cx, cy } = camera;
  const eye = toRoom(center);
  const data = new Float32Array(MAP.width * MAP.height);
  for (let y = 0; y < MAP.height; y++) {
    for (let x = 0; x < MAP.width; x++) {
      const a = (((x + 0.5) * PHOTO.width) / MAP.width - cx) / fx;
      const b = (((y + 0.5) * PHOTO.height) / MAP.height - cy) / fy;
      const world = [0, 1, 2].map((k) => r[k] * a + r[3 + k] * b + r[6 + k]) as Vec3;
      const d: Vec3 = [COS * world[0] - SIN * world[2], world[1], SIN * world[0] + COS * world[2]];
      // From inside a box, a ray leaves through the nearest of the three planes ahead of it.
      const z = Math.min(...d.map((v, k) => (v > 0 ? (ROOM[k] - eye[k]) / v : v < 0 ? -eye[k] / v : Infinity)));
      data[y * MAP.width + x] = z / scale;
    }
  }
  return { data, ...MAP };
}

describe('groupPhotos', () => {
  it('cuts a walk into even groups that cover every photo once', () => {
    expect(groupPhotos(16, 8)).toEqual([
      [0, 8],
      [8, 16],
    ]);
    const groups = groupPhotos(17, 8);
    expect(groups).toHaveLength(3);
    expect(groups.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i))).toEqual([...Array(17).keys()]);
    expect(Math.min(...groups.map(([a, b]) => b - a))).toBeGreaterThanOrEqual(5);
  });
});

describe('modelSize', () => {
  it("keeps the photo's shape in whole patches", () => {
    expect(modelSize(864, 1920)).toEqual({ width: 252, height: 560 });
    const { width, height } = modelSize(1600, 1200);
    expect([width % 14, height % 14]).toEqual([0, 0]);
    expect(width / height).toBeCloseTo(4 / 3, 1);
  });
});

describe('solveScales', () => {
  // Cameras along a line, each seeing the same points of the room, with depth maps in a scale of their own.
  const scales = [1.5, 2, 3, 0.8, 2.5];
  const photos = scales.map((_, i) => ({ ...PHOTO, camera: cameraAt([1 + i * 0.3, 1.5, 2], 23, 0) }));
  const cams = photos.map((p) => cameraAtSize(p, 432, 960));
  const depths = photos.map((p, i) => depthMap(p.camera, scales[i]));
  /** Details of the wall ahead, at the middle of a depth pixel of the first photo of each pair. */
  const matches: Match[] = photoPairs(cams).flatMap(([i, j]) =>
    Array.from({ length: 40 }, (_, k): Match[] => {
      const [px, py] = [36 + ((k * 31) % 180), 45 + ((k * 57) % 450)];
      const at: [number, number] = [(px + 0.5) / MAP.width, (py + 0.5) / MAP.height];
      const z = depths[i].data[py * MAP.width + px] * scales[i];
      const [right, up] = [(at[0] * 432 - cams[i].cx) / cams[i].focal, -(at[1] * 960 - cams[i].cy) / cams[i].focal];
      const point = cams[i].center.map(
        (c, a) => c + z * (cams[i].forward[a] + right * cams[i].right[a] + up * cams[i].up[a]),
      ) as Vec3;
      const seen = project(cams[j], ...point);
      const to: [number, number] = seen ? [seen.px / 432, seen.py / 960] : [-1, -1];
      return to.every((v) => v > 0 && v < 1) ? [{ i, j, at, to, depthM: z }] : [];
    }).flat(),
  );
  const expectScales = (found: (number | null)[]) =>
    found.forEach((s, i) => expect(Math.abs(s! / scales[i] - 1)).toBeLessThan(0.03));

  it("finds every photo's own scale at once", () => {
    expectScales(solveScales(cams, depths, matches));
  });

  it('is not moved by wrong matches', () => {
    const wrong = matches.map((m, n): Match => (n % 8 === 0 ? { ...m, to: [1 - m.to[0], 1 - m.to[1]] } : m));
    expectScales(solveScales(cams, depths, wrong));
  });

  it('leaves out a photo with too few details in common', () => {
    const lonely = matches.filter((m) => m.j !== 4);
    const found = solveScales(cams, depths, lonely);
    expect(found[4]).toBeNull();
    expectScales(found.slice(0, 4));
    expect(solveScales(cams, depths, [])).toEqual([null, null, null, null, null]);
  });
});

describe('photoPairs', () => {
  it('pairs photos taken near each other that look the same way', () => {
    const at = (x: number, heading: number) =>
      cameraAtSize({ ...PHOTO, camera: cameraAt([x, 1.5, 1], heading, 0) }, 432, 960);
    // Same place, near, far away, and turned round.
    expect(photoPairs([at(0, 0), at(0.01, 0), at(0.5, 0), at(3.5, 0), at(0.5, 180)])).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });
});

describe('a room from depth maps', () => {
  const photos: Pick<WalkPhoto, 'width' | 'height' | 'camera'>[] = Array.from({ length: 48 }, (_, i) => {
    const a = (i / 48) * 2 * Math.PI;
    const eye: Vec3 = [2.1 + 0.9 * Math.cos(a), 1.5, 1.7 + 0.6 * Math.sin(a)];
    return { ...PHOTO, camera: cameraAt(eye, i * 37, [0, -30, 30][i % 3]) };
  });

  it('comes out with its true size, whatever the scale of each photo', () => {
    const points: number[] = [];
    photos.forEach((p, i) => {
      const scale = 1 + (i % 5);
      const map = depthMap(p.camera, scale);
      addPoints(points, p, map, scale);
    });
    const { sizes } = measureRoom(new Float32Array(points));
    expect(sizes.length).toBeCloseTo(4.2, 1);
    expect(sizes.width).toBeCloseTo(3.4, 1);
    expect(sizes.height).toBeCloseTo(2.5, 1);
  });

  it('leaves a size out when a wall was never seen', () => {
    const points: number[] = [];
    // Only the corner at the origin: two walls, the floor, and nothing opposite them.
    for (let a = 0; a < 3; a += 0.03) {
      for (let b = 0; b < 2.4; b += 0.05) points.push(0, b, a, a, b, 0);
    }
    const { sizes } = measureRoom(new Float32Array(points));
    expect(sizes.length).toBeNull();
    expect(sizes.width).toBeNull();
  });

  it('drops pixels without depth, edges of objects and what is too far', () => {
    const photo = photos[0];
    const flat = (value: number) => ({ data: new Float32Array(MAP.width * MAP.height).fill(value), ...MAP });
    const count = (map: ReturnType<typeof flat>) => {
      const out: number[] = [];
      addPoints(out, photo, map, 1);
      return out.length / 3;
    };
    const all = count(flat(2));
    expect(all).toBeGreaterThan(300);
    expect(count(flat(0))).toBe(0);
    expect(count(flat(20))).toBe(0);
    expect(count(flat(Number.NaN))).toBe(0);
    const step = flat(2);
    for (let i = 0; i < step.data.length; i++) if (i % MAP.width > 130) step.data[i] = 4;
    expect(count(step)).toBeLessThan(all);
  });

  it('takes the depth away where the model is least sure', () => {
    const depth = new Float32Array(7001).fill(2);
    const confidence = Float32Array.from({ length: 7001 }, (_, i) => i / 7000);
    const kept = sureDepth(depth, confidence);
    expect(kept.filter((d) => d > 0).length / kept.length).toBeCloseTo(0.7, 2);
    expect([kept[0], kept[7000]]).toEqual([0, 2]);
  });

  it('makes near and far surfaces count by their area', () => {
    const wall = (z: number, step: number) => {
      const out: number[] = [];
      for (let x = 0; x < 1; x += step) for (let y = 0; y < 1; y += step) out.push(x, y, z);
      return out;
    };
    const near = thinned(wall(0.01, 0.002)).length;
    const far = thinned(wall(4.01, 0.01)).length;
    expect(near / far).toBeCloseTo(1, 1);
    expect(thinned([5, 5, 5, 5, 5, 5])).toHaveLength(0); // a stray point or two
  });
});

describe('compareWithTape', () => {
  it('gives no difference for a side when the other is missing: which one it is cannot be told', () => {
    const checks = compareWithTape({ length: 3.4, width: null, height: 2.5 }, { length: 4.2, width: 3.4, height: 2.4 });
    expect(checks.map((c) => c.error == null)).toEqual([true, true, false]);
  });

  it('matches the longer side whichever way it was taped', () => {
    const found = { length: 4.25, width: 3.3, height: 2.5 };
    const checks = compareWithTape(found, { length: 3.4, width: 4.2, height: null });
    expect(checks.map((c) => c.tape)).toEqual([4.2, 3.4, null]);
    expect(checks[0].error).toBeCloseTo(0.05);
    expect(checks[1].error).toBeCloseTo(-0.1);
    expect(checks[2].error).toBeNull();
  });
});

describe('readWalk', () => {
  const manifest = (over: object = {}, shot: object = {}) => ({
    app: 'room-scanner',
    capture: { pattern: 'walk' },
    measures: [
      { key: 'length', valueCm: 420 },
      { key: 'width', valueCm: null },
    ],
    shots: Array.from({ length: 10 }, (_, i) => ({
      file: `photos/${i}.jpg`,
      ...PHOTO,
      camera: cameraAt([1, 1.5, 1], i * 10, 0),
      ...(i === 9 ? shot : {}),
    })),
    ...over,
  });
  const files = (m: unknown) => ({
    ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`photos/${i}.jpg`, new Uint8Array(1)])),
    'manifest.json': new TextEncoder().encode(JSON.stringify(m)),
  });
  const codeOf = (f: Record<string, Uint8Array>) => {
    try {
      readWalk(f);
    } catch (error) {
      return (error as WalkError).code;
    }
    return null;
  };

  it('gives the photos with their cameras and the tape in meters', () => {
    const walk = readWalk(files(manifest()));
    expect(walk.photos).toHaveLength(10);
    expect(walk.tape).toEqual({ length: 4.2, width: null, height: null });
  });

  it.each([
    ['no camera', { camera: null }],
    ['a broken camera', { camera: { source: 'ar', rotation: [1] } }],
    ['another size', { width: 1000 }],
    ['no file', { file: 'photos/none.jpg' }],
  ])('skips a photo with %s', (_, shot) => {
    const walk = readWalk(files(manifest({}, shot)));
    expect([walk.photos.length, walk.skipped]).toEqual([9, 1]);
  });

  it('says why an archive cannot be used', () => {
    expect(codeOf({})).toBe('notCapture');
    expect(codeOf(files(null))).toBe('notCapture');
    expect(codeOf(files(manifest({ app: 'other' })))).toBe('notCapture');
    expect(codeOf(files(manifest({ capture: { pattern: 'sphere' } })))).toBe('notWalk');
    expect(codeOf(files(manifest({ shots: [] })))).toBe('fewPhotos');
  });
});

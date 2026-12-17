import type { CameraPose } from '../src/colmap';
import { mulMatVec, quatToMat, type Mat3, type Vec3 } from '../src/math';

/** Deterministic pseudo-random numbers for repeatable synthetic scenes. */
export function random(seed = 1) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export interface SyntheticRoom {
  points: Float32Array;
  cameras: CameraPose[];
}

/**
 * A box-shaped room (meters, Y up, centered, floor at 0) with optional solid boxes inside,
 * sampled as points on every visible surface, plus upright cameras looking around. Then the
 * whole scene is moved to an arbitrary frame (`rotation`, `scale`, `offset`), like an
 * unscaled reconstruction.
 */
export function syntheticRoom(options: {
  length: number;
  width: number;
  height: number;
  boxes?: { x: number; z: number; sx: number; sy: number; sz: number }[];
  rotation?: Mat3;
  scale?: number;
  offset?: Vec3;
  density?: number;
}): SyntheticRoom {
  const rnd = random(42);
  const { length: L, width: W, height: H } = options;
  const density = options.density ?? 400; // points per m²
  const pts: number[] = [];
  const surface = (n: number, at: () => Vec3) => {
    for (let i = 0; i < n; i++) pts.push(...at());
  };
  const u = (a: number, b: number) => a + (b - a) * rnd();
  // The floor under furniture is hidden, as in a real reconstruction.
  const under = (x: number, z: number) =>
    (options.boxes ?? []).some((b) => Math.abs(x - b.x) < b.sx / 2 && Math.abs(z - b.z) < b.sz / 2);
  surface(L * W * density, () => {
    for (;;) {
      const [x, z] = [u(-L / 2, L / 2), u(-W / 2, W / 2)];
      if (!under(x, z)) return [x, 0, z];
    }
  });
  surface(L * W * density * 0.3, () => [u(-L / 2, L / 2), H, u(-W / 2, W / 2)]); // ceilings: few points
  surface(L * H * density, () => [u(-L / 2, L / 2), u(0, H), -W / 2]);
  surface(L * H * density, () => [u(-L / 2, L / 2), u(0, H), W / 2]);
  surface(W * H * density, () => [-L / 2, u(0, H), u(-W / 2, W / 2)]);
  surface(W * H * density, () => [L / 2, u(0, H), u(-W / 2, W / 2)]);
  for (const b of options.boxes ?? []) {
    const [x0, x1, z0, z1] = [b.x - b.sx / 2, b.x + b.sx / 2, b.z - b.sz / 2, b.z + b.sz / 2];
    surface(b.sx * b.sz * density, () => [u(x0, x1), b.sy, u(z0, z1)]);
    surface(b.sx * b.sy * density, () => [u(x0, x1), u(0, b.sy), z0]);
    surface(b.sx * b.sy * density, () => [u(x0, x1), u(0, b.sy), z1]);
    surface(b.sz * b.sy * density, () => [x0, u(0, b.sy), u(z0, z1)]);
    surface(b.sz * b.sy * density, () => [x1, u(0, b.sy), u(z0, z1)]);
  }
  // Noise points seen through a doorway, outside the room.
  surface(50, () => [L / 2 + u(0.5, 3), u(0, 2), u(-0.5, 0.5)]);

  const rotation = options.rotation ?? [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const k = options.scale ?? 1;
  const offset = options.offset ?? [0, 0, 0];
  const move = (p: Vec3): Vec3 => {
    const r = mulMatVec(rotation, p);
    return [r[0] * k + offset[0], r[1] * k + offset[1], r[2] * k + offset[2]];
  };
  const points = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) points.set(move([pts[i], pts[i + 1], pts[i + 2]]), i);

  const cameras: CameraPose[] = [];
  for (let c = 0; c < 24; c++) {
    const yaw = (c / 24) * Math.PI * 2;
    const pitch = ((c % 3) - 1) * 0.6; // up, level and down, as the photosphere rows
    const forward: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const down: Vec3 = [
      right[1] * forward[2] - right[2] * forward[1],
      right[2] * forward[0] - right[0] * forward[2],
      right[0] * forward[1] - right[1] * forward[0],
    ];
    cameras.push({
      imageId: c + 1,
      cameraId: 1,
      name: `${c + 1}.jpg`,
      center: move([u(-1, 1), 1.4, u(-1, 1)]),
      right: mulMatVec(rotation, right),
      down: mulMatVec(rotation, down),
      forward: mulMatVec(rotation, forward),
    });
  }
  return { points, cameras };
}

/** An arbitrary rotation, as a reconstruction would have. */
export const TILTED = quatToMat(0.8, 0.3, -0.4, 0.33);

/** An axis-aligned solid box (meters, sitting on y = y0), as seen from all around. */
interface SolidBox {
  x: number;
  z: number;
  sx: number;
  sz: number;
  y0: number;
  y1: number;
}

/**
 * A scanned object: a table (top 1.6 × 0.9 m at 0.75 m, four legs) on a floor, with a chair
 * nearby, a stool further out and the room's walls, plus cameras walked around the table in three
 * rings of heights, aiming at it. Moved to an arbitrary frame like an unscaled reconstruction.
 */
export function syntheticObjectScene(
  options: {
    rotation?: Mat3;
    scale?: number;
    offset?: Vec3;
    /** Leave the table out: only the floor and the room are there. */
    empty?: boolean;
  } = {},
): SyntheticRoom & { truth: { length: number; width: number; height: number } } {
  const rnd = random(7);
  const u = (a: number, b: number) => a + (b - a) * rnd();
  const pts: number[] = [];
  const density = 3000; // points per m²
  const solid = (b: SolidBox) => {
    const [x0, x1, z0, z1] = [b.x - b.sx / 2, b.x + b.sx / 2, b.z - b.sz / 2, b.z + b.sz / 2];
    const h = b.y1 - b.y0;
    const add = (area: number, at: () => number[]) => {
      for (let i = 0; i < area * density; i++) pts.push(...at());
    };
    add(b.sx * b.sz, () => [u(x0, x1), b.y1, u(z0, z1)]);
    add(b.sx * b.sz * 0.5, () => [u(x0, x1), b.y0, u(z0, z1)]); // underside, seen from low down
    add(b.sx * h, () => [u(x0, x1), u(b.y0, b.y1), z0]);
    add(b.sx * h, () => [u(x0, x1), u(b.y0, b.y1), z1]);
    add(b.sz * h, () => [x0, u(b.y0, b.y1), u(z0, z1)]);
    add(b.sz * h, () => [x1, u(b.y0, b.y1), u(z0, z1)]);
  };
  const boxes: SolidBox[] = [];
  if (!options.empty) {
    boxes.push({ x: 0, z: 0, sx: 1.6, sz: 0.9, y0: 0.72, y1: 0.75 }); // table top
    for (const [x, z] of [
      [-0.75, -0.4],
      [0.75, -0.4],
      [-0.75, 0.4],
      [0.75, 0.4],
    ]) {
      boxes.push({ x, z, sx: 0.05, sz: 0.05, y0: 0, y1: 0.72 });
    }
  }
  boxes.push({ x: 1.15, z: 0.1, sx: 0.4, sz: 0.4, y0: 0, y1: 0.9 }); // chair, close by
  boxes.push({ x: -2.2, z: 1.5, sx: 0.5, sz: 0.5, y0: 0, y1: 0.5 }); // stool, far out
  boxes.forEach(solid);
  // Floor (sparser than the object, as reconstructions of plain floors are), hidden under feet.
  const under = (x: number, z: number) =>
    boxes.some((b) => b.y0 === 0 && Math.abs(x - b.x) < b.sx / 2 && Math.abs(z - b.z) < b.sz / 2);
  for (let i = 0; i < 6 * 5 * 600; i++) {
    const [x, z] = [u(-3, 3), u(-2.5, 2.5)];
    if (!under(x, z)) pts.push(x, u(-0.004, 0.004), z);
  }
  for (let i = 0; i < 6 * 2.5 * 300; i++) pts.push(u(-3, 3), u(0, 2.5), 2.5, u(-3, 3), u(0, 2.5), -2.5);
  for (let i = 0; i < 5 * 2.5 * 300; i++) pts.push(3, u(0, 2.5), u(-2.5, 2.5), -3, u(0, 2.5), u(-2.5, 2.5));

  const rotation = options.rotation ?? [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const k = options.scale ?? 1;
  const offset = options.offset ?? [0, 0, 0];
  const move = (p: Vec3): Vec3 => {
    const r = mulMatVec(rotation, p);
    return [r[0] * k + offset[0], r[1] * k + offset[1], r[2] * k + offset[2]];
  };
  const points = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) points.set(move([pts[i], pts[i + 1], pts[i + 2]]), i);

  const cameras: CameraPose[] = [];
  const rings = [
    { height: 1.3, count: 24 },
    { height: 1.9, count: 12 },
    { height: 0.5, count: 12 },
  ];
  for (const ring of rings) {
    for (let c = 0; c < ring.count; c++) {
      const angle = (c / ring.count) * Math.PI * 2;
      const center: Vec3 = [1.4 * Math.sin(angle), ring.height, 1.4 * Math.cos(angle)];
      const target: Vec3 = [u(-0.1, 0.1), 0.45 + u(-0.1, 0.1), u(-0.1, 0.1)];
      const d: Vec3 = [target[0] - center[0], target[1] - center[1], target[2] - center[2]];
      const n = Math.hypot(...d);
      const forward: Vec3 = [d[0] / n, d[1] / n, d[2] / n];
      const h = Math.hypot(forward[0], forward[2]);
      const right: Vec3 = [-forward[2] / h, 0, forward[0] / h];
      const down: Vec3 = [
        forward[1] * right[2] - forward[2] * right[1],
        forward[2] * right[0] - forward[0] * right[2],
        forward[0] * right[1] - forward[1] * right[0],
      ];
      cameras.push({
        imageId: cameras.length + 1,
        cameraId: 1,
        name: `${cameras.length + 1}.jpg`,
        center: move(center),
        right: mulMatVec(rotation, right),
        down: mulMatVec(rotation, down),
        forward: mulMatVec(rotation, forward),
      });
    }
  }
  return { points, cameras, truth: { length: 1.6, width: 0.9, height: 0.75 } };
}

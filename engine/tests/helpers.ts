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

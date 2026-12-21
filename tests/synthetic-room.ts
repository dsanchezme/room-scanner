import { worldRay, type ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import { surfaceGridPoints, type SurfaceHit } from '../src/surface';

/**
 * A made-up room for testing processing on the phone, rendered by casting a ray per pixel: a
 * 4.2 × 3.4 × 2.5 m room with an open door into a corridor, a window onto a bright outside, a
 * picture on a wall (which is not a window) and a table. Every surface has its own color and a
 * pattern of small squares, so the photos have details to match. The room stands turned and
 * offset in the AR session's space, as a real one would. Each photo comes with the pose AR
 * tracking would give and with grid hits like ARCore's (`surface.ts`): most on the floor and the
 * table, fewer on walls, few on the ceiling, none farther than 5 m (so none through the window).
 */

export const ROOM = { length: 4.2, width: 3.4, height: 2.5 };
export const DOOR = { x0: 0.6, x1: 1.5, top: 2.05 }; // in the wall at z = 0
export const WINDOW = { z0: 1.0, z1: 2.2, bottom: 0.9, top: 2.0 }; // in the wall at x = length
export const PICTURE = { x0: 1.0, x1: 1.8, y0: 1.2, y1: 1.8 }; // on the wall at z = width
export const TABLE = { x0: 2.4, x1: 3.4, z0: 1.4, z1: 2.2, top: 0.75 };

/** The room's place in the session: turned about Y and offset (floor at y = −1.4). */
export const TURN_DEG = 23;
export const OFFSET: Vec3 = [0.6, -1.4, -0.9];

type Rgb = [number, number, number];

/** An axis-aligned rectangle: `axis` is fixed at `at`; it spans [a0, a1] × [b0, b1] on the other two axes (in x y z order). */
interface Rect {
  axis: 0 | 1 | 2;
  at: number;
  a0: number;
  a1: number;
  b0: number;
  b1: number;
  color: Rgb;
  /** Contrast of the squares' pattern. */
  contrast: number;
  seed: number;
  /** Parts cut out (same axes as a/b). */
  holes?: { a0: number; a1: number; b0: number; b1: number }[];
  /** Painted parts: a different color, no hole. */
  paint?: { a0: number; a1: number; b0: number; b1: number; color: Rgb }[];
  /** Chance an AR hit test finds it. */
  hitChance: number;
  /** Tiles: square, `size` meters, with dark joints `joint` meters wide. */
  tiles?: { size: number; joint: number; color: Rgb };
}

const { length: L, width: W, height: H } = ROOM;

/** Variations of the room: a closed door (a leaf in another color), walls with almost no pattern. */
export interface SceneOptions {
  closedDoor?: boolean;
  /** Contrast of the walls' pattern (30 by default; 3 is a plain painted wall). */
  wallContrast?: number;
  /** Whether AR tracking finds the walls at all (it often does not on plain walls). */
  wallHits?: boolean;
  /** A tiled floor: tiles this size (meters) with 5 mm dark joints, instead of a plain one. */
  floorTiles?: number;
}

export type Scene = Rect[];

export function makeScene({
  closedDoor = false,
  wallContrast = 30,
  wallHits = true,
  floorTiles,
}: SceneOptions = {}): Scene {
  const wallChance = wallHits ? 0.5 : 0;
  const door = { a0: DOOR.x0, a1: DOOR.x1, b0: 0, b1: DOOR.top };
  const walls: Scene = [
    {
      axis: 1,
      at: 0,
      a0: 0,
      a1: L,
      b0: 0,
      b1: W,
      color: floorTiles ? [205, 200, 190] : [150, 110, 80],
      contrast: floorTiles ? 6 : 40,
      seed: 1,
      hitChance: 0.9,
      ...(floorTiles ? { tiles: { size: floorTiles, joint: 0.005, color: [90, 85, 80] as Rgb } } : {}),
    },
    { axis: 1, at: H, a0: 0, a1: L, b0: 0, b1: W, color: [225, 225, 215], contrast: 22, seed: 2, hitChance: 0.2 },
    {
      axis: 2,
      at: 0,
      a0: 0,
      a1: L,
      b0: 0,
      b1: H,
      color: [190, 170, 140],
      contrast: wallContrast,
      seed: 3,
      ...(closedDoor ? { paint: [{ ...door, color: [120, 80, 50] as Rgb }] } : { holes: [door] }),
      hitChance: wallChance,
    },
    {
      axis: 0,
      at: L,
      a0: 0,
      a1: H,
      b0: 0,
      b1: W,
      color: [160, 180, 190],
      contrast: wallContrast,
      seed: 4,
      holes: [{ a0: WINDOW.bottom, a1: WINDOW.top, b0: WINDOW.z0, b1: WINDOW.z1 }],
      hitChance: wallChance,
    },
    {
      axis: 2,
      at: W,
      a0: 0,
      a1: L,
      b0: 0,
      b1: H,
      color: [200, 160, 160],
      contrast: wallContrast,
      seed: 5,
      paint: [{ a0: PICTURE.x0, a1: PICTURE.x1, b0: PICTURE.y0, b1: PICTURE.y1, color: [60, 70, 120] }],
      hitChance: wallChance,
    },
    {
      axis: 0,
      at: 0,
      a0: 0,
      a1: H,
      b0: 0,
      b1: W,
      color: [170, 190, 150],
      contrast: wallContrast,
      seed: 6,
      hitChance: wallChance,
    },
    // Corridor behind the door.
    { axis: 2, at: -1.5, a0: -1, a1: 3, b0: 0, b1: H, color: [80, 120, 90], contrast: 40, seed: 7, hitChance: 0.5 },
    { axis: 1, at: 0, a0: -1, a1: 3, b0: -1.5, b1: 0, color: [120, 100, 90], contrast: 40, seed: 8, hitChance: 0.9 },
    // Outside, seen through the window: bright.
    { axis: 0, at: 9, a0: -3, a1: 6, b0: -6, b1: 10, color: [235, 245, 250], contrast: 25, seed: 9, hitChance: 0.5 },
    // The table: top and edges.
    {
      axis: 1,
      at: TABLE.top,
      a0: TABLE.x0,
      a1: TABLE.x1,
      b0: TABLE.z0,
      b1: TABLE.z1,
      color: [110, 70, 50],
      contrast: 35,
      seed: 10,
      hitChance: 0.9,
    },
    {
      axis: 2,
      at: TABLE.z0,
      a0: TABLE.x0,
      a1: TABLE.x1,
      b0: TABLE.top - 0.08,
      b1: TABLE.top,
      color: [90, 60, 40],
      contrast: 30,
      seed: 11,
      hitChance: 0.3,
    },
    {
      axis: 2,
      at: TABLE.z1,
      a0: TABLE.x0,
      a1: TABLE.x1,
      b0: TABLE.top - 0.08,
      b1: TABLE.top,
      color: [90, 60, 40],
      contrast: 30,
      seed: 12,
      hitChance: 0.3,
    },
    {
      axis: 0,
      at: TABLE.x0,
      a0: TABLE.top - 0.08,
      a1: TABLE.top,
      b0: TABLE.z0,
      b1: TABLE.z1,
      color: [90, 60, 40],
      contrast: 30,
      seed: 13,
      hitChance: 0.3,
    },
    {
      axis: 0,
      at: TABLE.x1,
      a0: TABLE.top - 0.08,
      a1: TABLE.top,
      b0: TABLE.z0,
      b1: TABLE.z1,
      color: [90, 60, 40],
      contrast: 30,
      seed: 14,
      hitChance: 0.3,
    },
  ];
  return walls;
}

/** Deterministic pseudo-random numbers (mulberry32). */
export function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hash = (i: number, j: number, seed: number) => {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(seed, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** The two coordinates of a point on a rectangle (the axes other than its own, in x y z order). */
const others = (axis: 0 | 1 | 2, p: Vec3): [number, number] =>
  axis === 0 ? [p[1], p[2]] : axis === 1 ? [p[0], p[2]] : [p[0], p[1]];

function colorAt(rect: Rect, a: number, b: number): Rgb {
  const paint = rect.paint?.find((q) => a >= q.a0 && a <= q.a1 && b >= q.b0 && b <= q.b1);
  const t = rect.tiles;
  const onJoint = (v: number) => t && ((v % t.size) + t.size) % t.size < t.joint;
  if (t && (onJoint(a) || onJoint(b))) return t.color;
  const base = paint?.color ?? rect.color;
  // Squares of 4 cm, and 12 cm, so there are details at two sizes.
  const n = hash(Math.floor(a / 0.04), Math.floor(b / 0.04), rect.seed) - 0.5;
  const m = hash(Math.floor(a / 0.12), Math.floor(b / 0.12), rect.seed + 50) - 0.5;
  const k = rect.contrast * (n + 0.6 * m);
  return [base[0] + k, base[1] + k, base[2] + k].map((v) => Math.max(0, Math.min(255, v))) as Rgb;
}

const RAD = Math.PI / 180;
const [COS, SIN] = [Math.cos(TURN_DEG * RAD), Math.sin(TURN_DEG * RAD)];

/** Room coordinates to session space. */
export function toSession(p: Vec3): Vec3 {
  return [COS * p[0] + SIN * p[2] + OFFSET[0], p[1] + OFFSET[1], -SIN * p[0] + COS * p[2] + OFFSET[2]];
}
const dirToSession = (d: Vec3): Vec3 => [COS * d[0] + SIN * d[2], d[1], -SIN * d[0] + COS * d[2]];
function toRoom(p: Vec3, direction = false): Vec3 {
  const q: Vec3 = direction ? p : [p[0] - OFFSET[0], p[1] - OFFSET[1], p[2] - OFFSET[2]];
  return [COS * q[0] - SIN * q[2], q[1], SIN * q[0] + COS * q[2]];
}

/** The nearest surface along a ray (room coordinates). */
function cast(scene: Scene, o: Vec3, d: Vec3): { t: number; rect: Rect; p: Vec3 } | null {
  let best: { t: number; rect: Rect; p: Vec3 } | null = null;
  for (const rect of scene) {
    const dk = d[rect.axis];
    if (Math.abs(dk) < 1e-9) continue;
    const t = (rect.at - o[rect.axis]) / dk;
    if (t <= 1e-4 || (best && t >= best.t)) continue;
    const p: Vec3 = [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];
    const [a, b] = others(rect.axis, p);
    if (a < rect.a0 || a > rect.a1 || b < rect.b0 || b > rect.b1) continue;
    if (rect.holes?.some((h) => a > h.a0 && a < h.a1 && b > h.b0 && b < h.b1)) continue;
    best = { t, rect, p };
  }
  return best;
}

export const FOCAL = 0.8; // focal length as a share of the width
export const PHOTO_W = 320;
export const PHOTO_H = 240;

/** The AR place of a camera at `eye` (room coordinates) looking along heading/pitch (degrees). */
export function placeAt(eye: Vec3, yawDeg: number, pitchDeg: number): ArPlace {
  const forwardRoom: Vec3 = [
    Math.sin(yawDeg * RAD) * Math.cos(pitchDeg * RAD),
    Math.sin(pitchDeg * RAD),
    -Math.cos(yawDeg * RAD) * Math.cos(pitchDeg * RAD),
  ];
  const f = dirToSession(forwardRoom);
  const rightRaw: Vec3 = [-f[2], 0, f[0]]; // forward × up
  const rn = Math.hypot(...rightRaw);
  const r: Vec3 = [rightRaw[0] / rn, 0, rightRaw[2] / rn];
  const u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const c = toSession(eye);
  return {
    view: [r[0], r[1], r[2], 0, u[0], u[1], u[2], 0, -f[0], -f[1], -f[2], 0, c[0], c[1], c[2], 1],
    projection: [2 * FOCAL, 0, 0, 0, 0, (2 * FOCAL * PHOTO_W) / PHOTO_H, 0, 0, 0, 0, -1, -1, 0, 0, -0.02, 0],
  };
}

/** A photo: RGBA pixels, top row first. */
export function render(scene: Scene, place: ArPlace): Uint8ClampedArray {
  const data = new Uint8ClampedArray(PHOTO_W * PHOTO_H * 4);
  for (let y = 0; y < PHOTO_H; y++) {
    for (let x = 0; x < PHOTO_W; x++) {
      const ray = worldRay(place, (x + 0.5) / PHOTO_W, (y + 0.5) / PHOTO_H);
      const hit = cast(scene, toRoom(ray.origin), toRoom(ray.direction, true));
      const color: Rgb = hit ? colorAt(hit.rect, ...others(hit.rect.axis, hit.p)) : [0, 0, 0];
      data.set([color[0], color[1], color[2], 255], (y * PHOTO_W + x) * 4);
    }
  }
  return data;
}

/** AR hits for a photo, as ARCore would give them (session space). */
export function hitsFor(scene: Scene, place: ArPlace, rng: () => number): SurfaceHit[] {
  const out: SurfaceHit[] = [];
  for (const { x, y } of surfaceGridPoints()) {
    const ray = worldRay(place, x, y);
    const o = toRoom(ray.origin);
    const d = toRoom(ray.direction, true);
    const hit = cast(scene, o, d);
    if (!hit || hit.t > 5 || rng() > hit.rect.hitChance) continue;
    const n: Vec3 = [0, 0, 0];
    n[hit.rect.axis] = d[hit.rect.axis] > 0 ? -1 : 1;
    const jitter = () => (rng() - 0.5) * 0.02;
    out.push({ p: toSession([hit.p[0] + jitter(), hit.p[1] + jitter(), hit.p[2] + jitter()]), n: dirToSession(n) });
  }
  return out;
}

/**
 * A walk round the room: four laps 0.8 m inside the walls at eye height, one facing the nearest
 * wall and three across the room (at the far walls, down at the floor, up at the ceiling).
 */
export function walk(perLap = 30): ArPlace[] {
  return walkPoses(perLap).map((p) => placeAt(p.eye, p.yaw, p.pitch));
}

/** A camera of the walk: where it is (room coordinates) and where it looks (degrees). */
export interface WalkPose {
  eye: Vec3;
  yaw: number;
  pitch: number;
}

/** The walk's camera poses (`walk`). */
export function walkPoses(perLap = 30): WalkPose[] {
  const inset = 0.8;
  const corners: [number, number][] = [
    [inset, inset],
    [L - inset, inset],
    [L - inset, W - inset],
    [inset, W - inset],
  ];
  // Facing out of the path, the side wall of each leg (yaw 0 looks along −Z), or across the room.
  const yaws = [0, 90, 180, 270];
  const perimeter = 2 * (L - 2 * inset + W - 2 * inset);
  const places: WalkPose[] = [];
  const rng = random(42);
  const laps = [
    { pitch: -5, across: false },
    { pitch: -8, across: true },
    { pitch: -40, across: true },
    { pitch: 30, across: true },
  ];
  for (const { pitch, across } of laps) {
    for (let k = 0; k < perLap; k++) {
      let s = (k / perLap) * perimeter;
      let leg = 0;
      for (; leg < 4; leg++) {
        const [a, b] = [corners[leg], corners[(leg + 1) % 4]];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (s <= len) break;
        s -= len;
      }
      leg = Math.min(leg, 3);
      const [a, b] = [corners[leg], corners[(leg + 1) % 4]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const t = s / len;
      const eye: Vec3 = [a[0] + t * (b[0] - a[0]), 1.45 + (rng() - 0.5) * 0.06, a[1] + t * (b[1] - a[1])];
      const yaw = yaws[leg] + (across ? 180 : 0) + (rng() - 0.5) * 30;
      places.push({ eye, yaw, pitch: pitch + (rng() - 0.5) * 8 });
    }
  }
  return places;
}

/**
 * AR hits for each photo of a walk, as the capture keeps them: those of the photo's own frame,
 * and those of `frames` frames on the way from the previous photo, each with its own camera.
 */
export function walkHits(scene: Scene, poses: readonly WalkPose[], rng: () => number, frames = 4): SurfaceHit[][] {
  return poses.map((pose, i) => {
    const own = hitsFor(scene, placeAt(pose.eye, pose.yaw, pose.pitch), rng);
    const prev = poses[i - 1];
    if (!prev || Math.abs(prev.pitch - pose.pitch) > 20 || Math.abs(prev.yaw - pose.yaw) > 60) return own;
    const extra: SurfaceHit[] = [];
    for (let f = 1; f <= frames; f++) {
      const t = f / (frames + 1);
      const lerp = (a: number, b: number) => a + t * (b - a);
      const eye: Vec3 = [
        lerp(prev.eye[0], pose.eye[0]),
        lerp(prev.eye[1], pose.eye[1]),
        lerp(prev.eye[2], pose.eye[2]),
      ];
      const place = placeAt(eye, lerp(prev.yaw, pose.yaw), lerp(prev.pitch, pose.pitch));
      const from: Vec3 = [place.view[12], place.view[13], place.view[14]];
      for (const h of hitsFor(scene, place, rng)) extra.push({ ...h, o: from });
    }
    return [...own, ...extra];
  });
}

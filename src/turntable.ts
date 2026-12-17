import type { Vec3 } from './hull';
import type { Match } from './features';

/**
 * Where each photo was taken from, as seen from the object, when the object was turned in the
 * hand in front of a still phone (`hand.ts`). Pure, so every step is unit tested.
 *
 * Seen from the object, a still camera and a turning object are the same as an object standing
 * still and a camera moving round it: what the visual hull (`hull.ts`) needs. The object turns
 * about its own center O, which sits on the ray through the middle of its outline, at a distance
 * that only sets the scale (here 1). A detail at depth λ along its ray in photo i is, in photo j,
 * at O_j + R (λ·ray − O_i). With free depths almost any turn explains a few matches (a shallow
 * object turned a lot looks like a deep one turned a little), so two things are fixed: the turn
 * is about the vertical (people turn things that way, `spinAngle`), and each detail sits on the
 * near side of a ball of the object's size (`predict`). The photos of the second and third turns
 * (on its side, upside down), which share few details with the first, are lined up by making
 * their outlines agree with the first turn's shape (`alignTurn`).
 *
 * Camera axes here: x right, y up, z forward (the hull's convention); image y grows downwards.
 */

/** Row-major 3 × 3 rotation. */
export type Rot = [number, number, number, number, number, number, number, number, number];

export const IDENTITY: Rot = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mul(a: Rot, b: Rot): Rot {
  const out = new Array(9).fill(0) as Rot;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    }
  }
  return out;
}

export const transpose = (r: Rot): Rot => [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]];

export const apply = (r: Rot, v: Vec3): Vec3 => [
  r[0] * v[0] + r[1] * v[1] + r[2] * v[2],
  r[3] * v[0] + r[4] * v[1] + r[5] * v[2],
  r[6] * v[0] + r[7] * v[1] + r[8] * v[2],
];

/** Rotation by the vector `w` (axis × angle in radians), Rodrigues' formula. */
export function expRot(w: Vec3): Rot {
  const angle = Math.hypot(...w);
  if (angle < 1e-12) return [...IDENTITY];
  const [x, y, z] = [w[0] / angle, w[1] / angle, w[2] / angle];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
  ];
}

/** Angle of a rotation, radians. */
export const rotAngle = (r: Rot) => Math.acos(Math.min(1, Math.max(-1, (r[0] + r[4] + r[8] - 1) / 2)));

/** Intrinsics of the photos the features were found in: focal length and center, pixels. */
export interface Lens {
  focal: number;
  cx: number;
  cy: number;
}

/** Unit ray (camera axes) through a pixel. */
export function rayOf(lens: Lens, px: number, py: number): Vec3 {
  const v: Vec3 = [(px - lens.cx) / lens.focal, -(py - lens.cy) / lens.focal, 1];
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
}

/** Pixel of a point in camera axes; null behind the camera. */
export function pixelOf(lens: Lens, p: Vec3): { x: number; y: number } | null {
  if (p[2] <= 1e-9) return null;
  return { x: lens.cx + (lens.focal * p[0]) / p[2], y: lens.cy - (lens.focal * p[1]) / p[2] };
}

/** One photo as the pose estimation needs it. */
export interface TurnView {
  /** Where the object's center is: the middle of its outline, pixels. */
  center: { x: number; y: number };
  /** Half the object's size seen from the camera, as a share of its distance (sin of its angular radius). */
  radius: number;
}

/** The object's center O in a photo's camera axes, at distance 1. */
export const centerOf = (lens: Lens, view: TurnView): Vec3 => rayOf(lens, view.center.x, view.center.y);

/** A match counts as explained within this many pixels (on photos about 480 pixels long). */
export const INLIER_PX = 4;
/** Fewer explained matches than this and the turn between two photos is not trusted. */
export const MIN_INLIERS = 10;
/** Largest turn looked for between two photos, degrees. */
export const MAX_SPIN_DEG = 60;

/**
 * Where a detail seen at pixel `at` in photo i shows in photo j if the object turned by `r`
 * (camera axes) about its center: the detail is taken to be on the side facing the camera of a
 * ball of the object's size around O (`radius`, a share of O's distance). Objects are not
 * balls, so single turns come out somewhat off; a whole turn is scaled to 360° afterwards
 * (`spinChain`) and the photos' outlines refine each one (`calibrate` in `hull.ts`).
 */
export function predict(
  lens: Lens,
  r: Rot,
  oi: Vec3,
  oj: Vec3,
  radius: number,
  at: { x: number; y: number },
): { x: number; y: number } | null {
  const ray = rayOf(lens, at.x, at.y);
  const along = ray[0] * oi[0] + ray[1] * oi[1] + ray[2] * oi[2];
  const oo = oi[0] * oi[0] + oi[1] * oi[1] + oi[2] * oi[2];
  const miss2 = Math.max(0, oo - along * along);
  const depth = along - Math.sqrt(Math.max(0, radius * radius - miss2));
  const local: Vec3 = [ray[0] * depth - oi[0], ray[1] * depth - oi[1], ray[2] * depth - oi[2]];
  const turned = apply(r, local);
  return pixelOf(lens, [turned[0] + oj[0], turned[1] + oj[1], turned[2] + oj[2]]);
}

/** The vertical (camera axes) of a camera pitched by `pitchDeg` (negative: looking down). */
export function verticalIn(pitchDeg: number): Vec3 {
  const p = (pitchDeg * Math.PI) / 180;
  return [0, Math.cos(p), Math.sin(p)];
}

/**
 * How far the object turned about `axis` (camera axes) between two photos, in degrees (positive:
 * counter-clockwise seen from the axis' tip), from matched details; null when too few agree.
 */
export function spinAngle(
  lens: Lens,
  vi: TurnView,
  vj: TurnView,
  matches: readonly Match[],
  axis: Vec3,
): { deg: number; inliers: number } | null {
  if (matches.length < MIN_INLIERS) return null;
  const oi = centerOf(lens, vi);
  const oj = centerOf(lens, vj);
  const radius = (vi.radius + vj.radius) / 2;
  const errors = (deg: number) => {
    const r = expRot([axis[0] * deg * RAD, axis[1] * deg * RAD, axis[2] * deg * RAD]);
    return matches.map((m) => {
      const p = predict(lens, r, oi, oj, radius, m.a);
      return p ? Math.hypot(p.x - m.b.x, p.y - m.b.y) : Infinity;
    });
  };
  const cost = (deg: number) => errors(deg).reduce((s, e) => s + Math.log1p((e / INLIER_PX) ** 2), 0);
  let best = { deg: 0, cost: Infinity };
  for (let deg = -MAX_SPIN_DEG; deg <= MAX_SPIN_DEG; deg += 1) {
    const c = cost(deg);
    if (c < best.cost) best = { deg, cost: c };
  }
  for (const step of [0.5, 0.25, 0.1]) {
    for (const deg of [best.deg - step, best.deg + step]) {
      const c = cost(deg);
      if (c < best.cost) best = { deg, cost: c };
    }
  }
  const inliers = errors(best.deg).filter((e) => e <= INLIER_PX).length;
  return inliers >= MIN_INLIERS ? { deg: best.deg, inliers } : null;
}

const RAD = Math.PI / 180;

/** Rotations that turn a box onto itself: the 24 ways an object can be held, as starts for `alignTurn`. */
export function cubeRotations(): Rot[] {
  const out: Rot[] = [];
  const axes: Vec3[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  for (const x of axes) {
    for (const y of axes) {
      if (Math.abs(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) > 0.5) continue;
      const z: Vec3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
      out.push([x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]);
    }
  }
  return out;
}

/**
 * How a later turn's photos line up with the first turn's: the rotation G (object axes of the
 * first turn → those of the later one) that makes `score` (agreement of the later photos'
 * outlines with the first turn's shape) highest. Scores the 24 ways of holding a box, then
 * refines the best `keep` of them by smaller and smaller tilts.
 */
export function alignTurn(
  score: (g: Rot) => number,
  keep = 24,
  onStep: (fraction: number) => void = () => {},
): { g: Rot; score: number } {
  const scored = cubeRotations()
    .map((g) => ({ g, score: score(g) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, keep);
  let best = scored[0];
  for (const [n, start] of scored.entries()) {
    let current = start;
    for (const deg of [20, 10, 5, 2.5]) {
      let improved = true;
      while (improved) {
        improved = false;
        for (let axis = 0; axis < 3; axis++) {
          for (const sign of [-1, 1]) {
            const w: Vec3 = [0, 0, 0];
            w[axis] = (sign * deg * Math.PI) / 180;
            const g = mul(current.g, expRot(w));
            const s = score(g);
            if (s > current.score + 1e-6) {
              current = { g, score: s };
              improved = true;
            }
          }
        }
      }
    }
    if (current.score > best.score) best = current;
    onStep((n + 1) / scored.length);
  }
  return best;
}

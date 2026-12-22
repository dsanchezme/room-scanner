import type { Vec3 } from './hull';

/**
 * Numbers from the depth test (`views/ar-test.ts`): how well this phone's ARCore depth, read
 * through WebXR depth sensing, measures a room. Everything later in a depth-based capture
 * (walls fitted to thousands of points, corners behind kitchen cabinets, doors and windows as
 * holes in a wall) depends on it, so it is measured before it is built on:
 *
 * - the distance straight ahead, from the depth (the middle of a small patch at the center of
 *   the picture) and from a hit test along the same ray, frame after frame;
 * - how much that distance wavers while the phone is held still (the noise);
 * - how flat a plain wall comes out: a plane is fitted to a grid of depth points over the picture
 *   and the spread of the points about it is the noise across the picture;
 * - against the tape: the user marks a few distances and measures them, and the error is the
 *   depth's distance minus the tape's.
 *
 * Pure, so every rule is unit tested; the device code only feeds it.
 */

export const DEPTH_PROBE = {
  /** The grid of depth samples over the picture, columns × rows. */
  gridCols: 16,
  gridRows: 12,
  /** The center patch, as a share of the picture's width and height each way from the middle. */
  centerHalf: 0.04,
  /** Frames a mark collects: about a second at 30 frames per second. */
  markFrames: 30,
  /** A grid with fewer valid samples than this share says nothing about flatness. */
  minValidShare: 0.5,
  /**
   * The verdict's bounds, decision criteria for building on the depth, not measurements: the
   * error against the tape as a share of the distance, and the flatness (spread about the
   * fitted plane, meters). Good: within 2 % and 1.5 cm; usable: within 5 % and 4 cm.
   */
  goodError: 0.02,
  goodFlatM: 0.015,
  usableError: 0.05,
  usableFlatM: 0.04,
} as const;

/** A depth sample: normalized view coordinates (0–1, from the picture's top left) and meters (0: none). */
export interface DepthSample {
  u: number;
  v: number;
  d: number;
}

/**
 * Where to read the depth, in normalized view coordinates: the grid, row by row at the center of
 * each cell, then a 3 × 3 patch at the center of the picture for the distance straight ahead.
 */
export function gridPoints(cfg = DEPTH_PROBE): [number, number][] {
  const points: [number, number][] = [];
  for (let r = 0; r < cfg.gridRows; r++) {
    for (let c = 0; c < cfg.gridCols; c++) points.push([(c + 0.5) / cfg.gridCols, (r + 0.5) / cfg.gridRows]);
  }
  const step = cfg.centerHalf / 2;
  for (const dv of [-step, 0, step]) for (const du of [-step, 0, step]) points.push([0.5 + du, 0.5 + dv]);
  return points;
}

/**
 * A depth sample as a point in the camera's frame (meters; x right, y up, the camera looking
 * along −z), through the view's projection matrix (column-major, as WebXR gives it). The depth
 * is the distance along the camera's axis, as WebXR depth sensing gives it.
 */
export function unproject({ u, v, d }: DepthSample, projection: ArrayLike<number>): Vec3 {
  const [xNdc, yNdc] = [2 * u - 1, 1 - 2 * v];
  return [((xNdc + projection[8]) * d) / projection[0], ((yNdc + projection[9]) * d) / projection[5], -d];
}

/** The middle value; null for none. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The distance straight ahead: the middle of the valid samples in the center patch; null when none is valid. */
export function centerDepth(samples: readonly DepthSample[], cfg = DEPTH_PROBE): number | null {
  return median(
    samples
      .filter((s) => s.d > 0 && Math.abs(s.u - 0.5) <= cfg.centerHalf && Math.abs(s.v - 0.5) <= cfg.centerHalf)
      .map((s) => s.d),
  );
}

/** The plane that best fits the points (least squares) and the spread of the points about it (root mean square, meters). */
export function fitPlane(points: readonly Vec3[]): { normal: Vec3; rmsM: number } | null {
  if (points.length < 3) return null;
  const n = points.length;
  const mean: Vec3 = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) mean[k] += p[k] / n;
  const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of points) {
    const d = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i * 3 + j] += (d[i] * d[j]) / n;
  }
  const { values, vectors } = symmetricEigen(cov);
  // The normal is the direction the points spread least along.
  let k = 0;
  for (let i = 1; i < 3; i++) if (values[i] < values[k]) k = i;
  const normal: Vec3 = [vectors[k], vectors[3 + k], vectors[6 + k]];
  // Points all on one line (or one spot) give no plane.
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted[1] <= 1e-12) return null;
  return { normal, rmsM: Math.sqrt(Math.max(0, values[k])) };
}

/** Eigenvalues and eigenvectors (columns of a row-major 3 × 3) of a symmetric 3 × 3 matrix (Jacobi rotations). */
function symmetricEigen(m: readonly number[]): { values: number[]; vectors: number[] } {
  const a = [...m];
  const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[1] * a[1] + a[2] * a[2] + a[5] * a[5];
    if (off < 1e-24) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      const apq = a[p * 3 + q];
      if (Math.abs(apq) < 1e-30) continue;
      const theta = (a[q * 3 + q] - a[p * 3 + p]) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const [akp, akq] = [a[k * 3 + p], a[k * 3 + q]];
        a[k * 3 + p] = c * akp - s * akq;
        a[k * 3 + q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const [apk, aqk] = [a[p * 3 + k], a[q * 3 + k]];
        a[p * 3 + k] = c * apk - s * aqk;
        a[q * 3 + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const [vkp, vkq] = [v[k * 3 + p], v[k * 3 + q]];
        v[k * 3 + p] = c * vkp - s * vkq;
        v[k * 3 + q] = s * vkp + c * vkq;
      }
    }
  }
  return { values: [a[0], a[4], a[8]], vectors: v };
}

/** What one frame of depth says: the distance ahead, from the depth and from a hit test, and the flatness over the picture. */
export interface DepthFrame {
  /** Meters straight ahead from the depth; null when the center has none. */
  centerM: number | null;
  /** Meters straight ahead (along the camera's axis) to the hit test's point; null without one. */
  hitM: number | null;
  /** Spread of the grid's points about their plane (meters); null with too few valid samples. */
  flatM: number | null;
  /** Share of the grid with a depth. */
  validShare: number;
}

/** One frame's numbers from its grid of samples (and the hit test's distance, if any). */
export function readFrame(
  samples: readonly DepthSample[],
  projection: ArrayLike<number>,
  hitM: number | null,
  cfg = DEPTH_PROBE,
): DepthFrame {
  const valid = samples.filter((s) => s.d > 0);
  const validShare = samples.length ? valid.length / samples.length : 0;
  const plane = validShare >= cfg.minValidShare ? fitPlane(valid.map((s) => unproject(s, projection))) : null;
  return { centerM: centerDepth(samples, cfg), hitM, flatM: plane?.rmsM ?? null, validShare };
}

/** A distance the user marked: the frames of about a second held still, summed up. */
export interface DepthMarkSummary {
  frames: number;
  /** The middle of the frames' distances from the depth (meters); null when none had one. */
  depthM: number | null;
  /** How much it wavered: the spread between its 10th and 90th percentile (meters). */
  noiseM: number | null;
  /** The middle of the hit test's distances (meters). */
  hitM: number | null;
  /** The middle of the frames' flatness (meters). */
  flatM: number | null;
  validShare: number;
}

/** Collects the frames of one mark. */
export class DepthMark {
  private readonly frames: DepthFrame[] = [];

  constructor(private readonly cfg = DEPTH_PROBE) {}

  /** Adds a frame; true once the mark has all it needs. */
  add(frame: DepthFrame): boolean {
    if (!this.full()) this.frames.push(frame);
    return this.full();
  }

  full(): boolean {
    return this.frames.length >= this.cfg.markFrames;
  }

  summary(): DepthMarkSummary {
    const values = (key: 'centerM' | 'hitM' | 'flatM') =>
      this.frames.map((f) => f[key]).filter((x): x is number => x !== null);
    const depths = values('centerM').sort((a, b) => a - b);
    const at = (q: number) => depths[Math.min(depths.length - 1, Math.floor(q * depths.length))];
    return {
      frames: this.frames.length,
      depthM: median(depths),
      noiseM: depths.length >= 2 ? at(0.9) - at(0.1) : null,
      hitM: median(values('hitM')),
      flatM: median(values('flatM')),
      validShare: this.frames.length ? this.frames.reduce((s, f) => s + f.validShare, 0) / this.frames.length : 0,
    };
  }
}

/** The depth's error against the tape (meters, positive when the depth reads further); null without both. */
export function tapeError(mark: DepthMarkSummary, tapeCm: number | null): number | null {
  if (mark.depthM === null || tapeCm === null || !(tapeCm > 0)) return null;
  return mark.depthM - tapeCm / 100;
}

export type DepthVerdict = 'good' | 'usable' | 'poor' | 'unknown';

/**
 * Whether the depth is worth building on, from the marks measured with the tape: the worst
 * error as a share of its distance, and the worst flatness. Unknown without a measured mark.
 */
export function depthVerdict(
  marks: readonly { mark: DepthMarkSummary; tapeCm: number | null }[],
  cfg = DEPTH_PROBE,
): DepthVerdict {
  const measured = marks.filter(({ mark, tapeCm }) => tapeError(mark, tapeCm) !== null);
  if (!measured.length) return 'unknown';
  const error = Math.max(...measured.map(({ mark, tapeCm }) => Math.abs(tapeError(mark, tapeCm)!) / (tapeCm! / 100)));
  const flats = measured.map(({ mark }) => mark.flatM).filter((f): f is number => f !== null);
  const flat = flats.length ? Math.max(...flats) : Infinity;
  if (error <= cfg.goodError && flat <= cfg.goodFlatM) return 'good';
  if (error <= cfg.usableError && flat <= cfg.usableFlatM) return 'usable';
  return 'poor';
}

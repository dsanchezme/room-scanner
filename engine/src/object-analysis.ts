import {
  dimension,
  estimateUp,
  labelComponents,
  placementMatrix,
  rotatePoints,
  solveScale,
  wallAngle,
  type Analysis,
  type TapeMeasure,
} from './analysis';
import type { CameraPose } from './colmap';
import { median, mulMat, mulMatVec, quantileSorted, rotationBetween, rotY, type Mat3, type Vec3 } from './math';
import type { ModelResult, WarningCode } from '../../src/model-format';
import { MAT_SCALE_KEY, objectScaleSamples, scaleFromReference } from '../../src/scale';

/**
 * Turns the reconstruction of a scanned object (photos taken walking around it) into the object
 * alone, in meters: finds which way is up, where the object is (the point every photo looks at),
 * the surface it stands on, and the object's own extent on that surface; lines its longest side
 * up with X, puts it on y = 0 and sets the scale from the tape. Also returns the box that cuts the
 * object out of everything else the photos saw (floor, walls, other furniture). Pure: points and
 * camera poses in, numbers out, so every rule is covered by unit tests with synthetic scenes.
 *
 * Assumes what the capture asks for: the object stands on a floor or another surface that is
 * wider than the walk around it, and the user kept it in the middle of the screen.
 */

/** Share of the walk radius searched for the object: beyond it are the user's feet and the room. */
const SEARCH_RADIUS = 0.9;
/** Ring (share of the walk radius) where the supporting surface shows around the object. */
const SUPPORT_RING: readonly [number, number] = [0.5, 0.9];
/** Height bins of the support search and cells of the footprint grid, as shares of the radius. */
const BIN = 1 / 50;
const CELL = 1 / 50;
/** A candidate object area must reach this close (share of the radius) to the aim point. */
const NEAR_AIM = 0.35;
/** An area this close to the aim point (share of the radius) is under it: that is the object. */
const ON_AIM = 0.06;
/** Margin added around the object's extent when cutting it out, as a share of its size. */
const CROP_MARGIN = 0.04;

export interface ObjectCrop {
  /** Rotation from reconstruction to object axes (Y up, longest side along X). */
  rotation: Mat3;
  /** In rotated reconstruction units: footprint center and the supporting surface's height. */
  center: Vec3;
  /** Half sizes along X and Z, and the height range above the surface, in the same units. */
  halfX: number;
  halfZ: number;
  minY: number;
  maxY: number;
}

export interface ObjectAnalysis extends Analysis {
  /** Box that keeps the object; null when the object could not be told apart. */
  crop: ObjectCrop | null;
}

/** Whether a reconstruction point (in reconstruction units) lies inside the crop box. */
export function insideCrop(crop: ObjectCrop, x: number, y: number, z: number): boolean {
  const p = mulMatVec(crop.rotation, [x, y, z]);
  const dy = p[1] - crop.center[1];
  return (
    Math.abs(p[0] - crop.center[0]) <= crop.halfX &&
    Math.abs(p[2] - crop.center[2]) <= crop.halfZ &&
    dy >= crop.minY &&
    dy <= crop.maxY
  );
}

/**
 * The point closest to every camera's line of sight (least squares): where the photos look,
 * i.e. the object. Returns null when the lines are (nearly) parallel.
 */
export function aimPoint(cameras: readonly Pick<CameraPose, 'center' | 'forward'>[]): Vec3 | null {
  const a: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const b: Vec3 = [0, 0, 0];
  for (const { center: c, forward: f } of cameras) {
    const n = Math.hypot(...f) || 1;
    const u: Vec3 = [f[0] / n, f[1] / n, f[2] / n];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const m = (i === j ? 1 : 0) - u[i] * u[j];
        a[i][j] += m;
        b[i] += m * c[j];
      }
    }
  }
  return solve3(a, b);
}

/** Solves a·x = b (Cramer's rule); null when a is singular. */
function solve3(a: Mat3, b: Vec3): Vec3 | null {
  const det = (m: Mat3) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(a);
  const scaleOf = Math.max(...a.flat().map(Math.abs), 1e-12);
  if (Math.abs(d) < 1e-9 * scaleOf ** 3) return null;
  const column = (k: number): Mat3 => a.map((row, i) => row.map((v, j) => (j === k ? b[i] : v))) as Mat3;
  return [det(column(0)) / d, det(column(1)) / d, det(column(2)) / d];
}

/**
 * Height of the surface the object stands on, from upright points: the lowest strong layer of
 * points below the aim point. Points of the ring around the object are used when there are
 * enough, since there the surface shows all around while the object's own top does not.
 */
export function supportHeight(points: Float32Array, aim: Vec3, radius: number): number | null {
  const bin = radius * BIN;
  const ring: number[] = [];
  const all: number[] = [];
  const floorLimit = aim[1] - radius * 4; // far below: noise, not a surface the object stands on
  let low = Infinity;
  for (let i = 0; i < points.length; i += 3) {
    const y = points[i + 1];
    if (y >= aim[1] || y < floorLimit) continue;
    const d = Math.hypot(points[i] - aim[0], points[i + 2] - aim[2]) / radius;
    if (d > SEARCH_RADIUS) continue;
    all.push(y);
    if (d >= SUPPORT_RING[0] && d <= SUPPORT_RING[1]) ring.push(y);
  }
  const ys = ring.length >= 50 ? ring : all;
  if (ys.length < 20) return null;
  for (const y of ys) low = Math.min(low, y);
  const counts = new Uint32Array(Math.floor((aim[1] - low) / bin) + 1);
  for (const y of ys) counts[Math.min(counts.length - 1, Math.floor((y - low) / bin))]++;
  // Smooth over three bins, so a surface split across two bins still counts as one layer.
  const smooth = Array.from(counts, (_, i) => (counts[i - 1] ?? 0) + counts[i] + (counts[i + 1] ?? 0));
  const strongest = Math.max(...smooth);
  const layer = smooth.findIndex((n) => n >= strongest * 0.3);
  const near = ys.filter((y) => Math.abs(y - (low + (layer + 0.5) * bin)) <= bin * 1.5);
  return median(near);
}

interface Located {
  /** Points of the object (upright reconstruction units). */
  points: Float32Array;
  ground: number;
}

/**
 * The object's points: those above the support, inside the walk, in the area of the floor plan
 * nearest to the aim point (other furniture and the walls are other areas). Null if none.
 */
function locateObject(points: Float32Array, aim: Vec3, radius: number, ground: number): Located | null {
  const cell = radius * CELL;
  const reach = radius * SEARCH_RADIUS;
  const n = Math.ceil((2 * reach) / cell);
  const above = ground + radius * BIN * 2; // clear of the surface and its noise
  const cellOf = (x: number, z: number) => {
    const i = Math.floor((x - aim[0] + reach) / cell);
    const j = Math.floor((z - aim[2] + reach) / cell);
    return i < 0 || j < 0 || i >= n || j >= n ? -1 : j * n + i;
  };
  const counts = new Uint32Array(n * n);
  for (let p = 0; p < points.length; p += 3) {
    if (points[p + 1] <= above) continue;
    if (Math.hypot(points[p] - aim[0], points[p + 2] - aim[2]) > reach) continue;
    const c = cellOf(points[p], points[p + 2]);
    if (c >= 0) counts[c]++;
  }
  const nonzero = [...counts].filter((c) => c > 0);
  if (!nonzero.length) return null;
  const threshold = Math.max(2, median(nonzero) * 0.3);
  // No closing of small gaps here (unlike room furniture): a chair a hand's width from the table
  // must stay a separate area. The object's own parts already touch from above (legs under a top).
  const occupied = Uint8Array.from(counts, (c) => (c >= threshold ? 1 : 0));
  const { label, comps } = labelComponents(occupied, n, n);

  const center = (n - 1) / 2;
  const fromAim = (c: number) => Math.hypot((c % n) - center, Math.floor(c / n) - center) * cell;
  const areas = comps.map((comp, index) => ({
    index,
    size: comp.cells.length,
    distance: Math.min(...comp.cells.map(fromAim)),
  }));
  // The area right under the aim point is the object; when none is (the aim fell between two
  // pieces), the biggest area near it.
  const onAim = areas.filter((a) => a.distance <= radius * ON_AIM).sort((a, b) => a.distance - b.distance)[0];
  const chosen = onAim ?? areas.filter((a) => a.distance <= radius * NEAR_AIM).sort((a, b) => b.size - a.size)[0];
  if (!chosen) return null;

  const kept: number[] = [];
  for (let p = 0; p < points.length; p += 3) {
    if (points[p + 1] <= above) continue;
    const c = cellOf(points[p], points[p + 2]);
    if (c >= 0 && label[c] === chosen.index) kept.push(points[p], points[p + 1], points[p + 2]);
  }
  return kept.length >= 30 ? { points: Float32Array.from(kept), ground } : null;
}

const sortedAxis = (points: Float32Array, axis: number) => {
  const out = new Float64Array(points.length / 3);
  for (let i = axis, k = 0; i < points.length; i += 3, k++) out[k] = points[i];
  return out.sort();
};

// Shared with processing on the phone.
export { objectScaleSamples } from '../../src/scale';

export function analyzeObject(input: {
  points: Float32Array;
  cameras: readonly CameraPose[];
  measures: readonly TapeMeasure[];
  /**
   * For each camera, the direction (world) from it to the object the user chose by tapping it,
   * when known (`silhouette.ts`); otherwise the camera's own viewing direction is used.
   */
  targets?: readonly (Vec3 | null)[];
  /** Meters per reconstruction unit from the scan mat or AR tracking (`scaleFromCenters`). */
  matFactor?: number | null;
  /** Where `matFactor` comes from: the scan mat by default, or AR tracking. */
  scaleKey?: string;
}): ObjectAnalysis {
  if (input.points.length < 30) throw new Error('Too few points to measure the object');
  const up = estimateUp(input.cameras);
  const upright = rotationBetween(up, [0, 1, 0]);
  const cams = input.cameras.map((c, i) => ({
    center: mulMatVec(upright, c.center),
    forward: mulMatVec(upright, input.targets?.[i] ?? c.forward),
  }));
  const p1 = rotatePoints(input.points, upright);

  const aim = aimPoint(cams);
  const radius = aim ? median(cams.map((c) => Math.hypot(c.center[0] - aim[0], c.center[2] - aim[2]))) : 0;
  const ground = aim && radius > 0 ? supportHeight(p1, aim, radius) : null;
  const found = aim && ground != null ? locateObject(p1, aim, radius, ground) : null;
  if (!aim || ground == null || !found) return notFound(p1, upright, aim, input.measures);
  return measureObject(
    found.points,
    ground,
    upright,
    input.measures,
    {
      margin: radius * CELL,
      // Just above the surface, so the floor goes and the feet of the object stay.
      minY: radius * BIN * 0.5,
    },
    input.matFactor ?? null,
    input.scaleKey,
  );
}

/**
 * The same for a small object turned in the hand in front of a still phone (pattern `hand`).
 * Its points are already only the object (the photos' outlines kept them, `silhouette.ts`), and
 * there is no surface under it. Up is taken from the photos of the first turn, when the object
 * was held upright and the phone circled it, as seen from the object; its bottom is its lowest
 * point.
 */
export function analyzeHandObject(input: {
  points: Float32Array;
  cameras: readonly CameraPose[];
  measures: readonly TapeMeasure[];
  /** Cameras of the first, upright turn; all cameras when empty. */
  uprightCameras: readonly CameraPose[];
}): ObjectAnalysis {
  const cameras = input.uprightCameras.length >= 3 ? input.uprightCameras : input.cameras;
  if (!cameras.length) throw new Error('No cameras to estimate the vertical from');
  const upright = rotationBetween(estimateUp(cameras), [0, 1, 0]);
  const p1 = rotatePoints(input.points, upright);
  if (p1.length < 30 * 3) return notFound(p1, upright, null, input.measures);
  const bottom = quantileSorted(sortedAxis(p1, 1), 0.01);
  return measureObject(p1, bottom, upright, input.measures, { margin: 0, minY: -Infinity });
}

const tapeOf = (measures: readonly TapeMeasure[]) => (key: string) =>
  measures.find((m) => m.key === key)?.valueCm ?? null;

/** Nothing to cut out: keep the whole model upright, sizes only from the tape. */
function notFound(p1: Float32Array, upright: Mat3, aim: Vec3 | null, measures: readonly TapeMeasure[]): ObjectAnalysis {
  const tape = tapeOf(measures);
  const lowest = p1.length ? quantileSorted(sortedAxis(p1, 1), 0.01) : 0;
  const at: Vec3 = aim ? [aim[0], lowest, aim[2]] : [0, lowest, 0];
  return {
    matrix: placementMatrix(upright, at, 1),
    scale: solveScale([]),
    dimensions: {
      length: dimension(tape('objectLength'), 0, null),
      width: dimension(tape('objectWidth'), 0, null),
      height: dimension(tape('objectHeight'), 0, null),
    },
    outline: [],
    objects: [],
    warnings: ['objectNotFound', 'noScale'],
    crop: null,
  };
}

/**
 * Axes, sizes, scale and the crop box of an object from its upright points, standing on
 * `ground`. `margin` is added around the crop box (in reconstruction units); `minY` is where the
 * box starts above the ground.
 */
function measureObject(
  points: Float32Array,
  ground: number,
  upright: Mat3,
  measures: readonly TapeMeasure[],
  box: { margin: number; minY: number },
  /** Meters per unit from the scan mat or AR tracking; the tape then only checks it. */
  matFactor: number | null = null,
  scaleKey = MAT_SCALE_KEY,
): ObjectAnalysis {
  const tape = tapeOf(measures);
  let yaw = wallAngle(points);
  let p2 = rotatePoints(points, rotY(yaw));
  let xs = sortedAxis(p2, 0);
  let zs = sortedAxis(p2, 2);
  const span = (v: Float64Array) => quantileSorted(v, 0.99) - quantileSorted(v, 0.01);
  if (span(zs) > span(xs)) {
    yaw += Math.PI / 2; // make X the long side
    p2 = rotatePoints(points, rotY(yaw));
    xs = sortedAxis(p2, 0);
    zs = sortedAxis(p2, 2);
  }
  const ys = sortedAxis(p2, 1);
  const [x0, x1] = [quantileSorted(xs, 0.01), quantileSorted(xs, 0.99)];
  const [z0, z1] = [quantileSorted(zs, 0.01), quantileSorted(zs, 0.99)];
  const top = quantileSorted(ys, 0.99);
  const ext = { long: x1 - x0, short: z1 - z0, height: top - ground };

  const warnings: WarningCode[] = [];
  const samples = objectScaleSamples(measures, ext);
  const scaleInfo =
    matFactor != null ? scaleFromReference({ key: scaleKey, factor: matFactor }, samples) : solveScale(samples);
  if (scaleInfo.factor == null) warnings.push('noScale');
  else if ((scaleInfo.spread ?? 0) > 0.1) warnings.push('scaleDisagrees');
  const f = scaleInfo.factor;

  const rotation = mulMat(rotY(yaw), upright);
  const center: Vec3 = [(x0 + x1) / 2, ground, (z0 + z1) / 2];
  const dimensions: ModelResult['dimensions'] = {
    length: dimension(tape('objectLength'), ext.long, f),
    width: dimension(tape('objectWidth'), ext.short, f),
    height: dimension(tape('objectHeight'), ext.height, f),
  };
  const outline: [number, number][] =
    f != null
      ? [
          [-(ext.long * f) / 2, -(ext.short * f) / 2],
          [(ext.long * f) / 2, -(ext.short * f) / 2],
          [(ext.long * f) / 2, (ext.short * f) / 2],
          [-(ext.long * f) / 2, (ext.short * f) / 2],
        ]
      : [];
  const margin = CROP_MARGIN * Math.max(ext.long, ext.short, ext.height) + box.margin;
  return {
    matrix: placementMatrix(rotation, center, f ?? 1),
    scale: scaleInfo,
    dimensions,
    outline,
    objects: [],
    warnings,
    crop: {
      rotation,
      center,
      halfX: ext.long / 2 + margin,
      halfZ: ext.short / 2 + margin,
      minY: Math.max(box.minY, -margin),
      maxY: ext.height + margin,
    },
  };
}

import { cameraCenter, worldRay, type ArPlace } from './ar';
import { median, type DepthMarkSummary } from './depth-probe';
import { sampleMap, type PhotoMarkSummary, type ValueMap } from './photo-depth';
import type { SurfaceHit } from './surface';

/**
 * A wall measured where it meets the floor, from one picture (`views/photo-depth-test.ts`). On a
 * phone whose ARCore finds no plain wall, two things still hold: ARCore's floor is in meters, and
 * the depth model, though it cannot tell how far anything is, does see where the floor turns up
 * into the wall. Down each column of the picture the model's value (an inverse depth up to a
 * scale and a shift) changes linearly over a flat surface, so the floor and the wall are two
 * straight runs and the crease between them is where the wall stands. Each crease, cast onto
 * ARCore's floor, is a point of the wall's foot in meters; a line through those points is the
 * wall, and its distance from the camera is what a tape held level to the wall measures. Nothing
 * here depends on the model's scale. Pure, so it is unit tested.
 */

export const FLOOR_LINE = {
  /** Columns of the picture searched for the crease, across the middle. */
  columns: 13,
  fromX: 0.15,
  toX: 0.85,
  /** The part of each column searched (shares from the top): the ceiling's crease stays out. */
  fromY: 0.2,
  /** Samples down each column. */
  rows: 160,
  /** Samples each run needs at least, above and below the crease. */
  minRun: 10,
  /** Two runs must leave at most this share of one straight run's error, or there is no crease. */
  maxFitShare: 0.5,
  /** Going down, the floor must come nearer faster than the wall by this share of its own rate. */
  minCrease: 0.3,
  /**
   * How far the model rounds a crease (a share of the picture's height, about its 14-pixel patch):
   * the two runs are fitted again this far from the split, and the crease is where they cross.
   */
  blur: 0.025,
  /** A hit is on the floor when its normal is this close to straight up (cosine)… */
  floorNormal: 0.9,
  /** …and it is this far below the camera, at least (meters). */
  floorBelowM: 0.5,
  minFloorHits: 5,
  /** Points of the wall's foot farther than this from the line are left out of it (meters). */
  lineToleranceM: 0.03,
  /** Points the line needs at least. */
  minPoints: 4,
} as const;

/**
 * The floor's height (session space) from surface hits: the middle height of the hits facing up
 * well below the camera. Null with too few.
 */
export function floorHeight(hits: readonly SurfaceHit[], cameraY: number, cfg = FLOOR_LINE): number | null {
  const heights = hits
    .filter((h) => h.n[1] >= cfg.floorNormal && h.p[1] <= cameraY - cfg.floorBelowM)
    .map((h) => h.p[1]);
  return heights.length >= cfg.minFloorHits ? median(heights) : null;
}

/** The sums over a run of samples that a straight-line fit needs. */
interface Sums {
  n: number;
  t: number;
  v: number;
  tt: number;
  tv: number;
  vv: number;
}

/** A straight line's fit over a run: its slope, where it crosses t = 0, and what is left (sum of squares). */
function lineFit(s: Sums): { slope: number; intercept: number; error: number } {
  const sxx = s.tt - (s.t * s.t) / s.n;
  const sxy = s.tv - (s.t * s.v) / s.n;
  const syy = s.vv - (s.v * s.v) / s.n;
  const slope = sxx > 0 ? sxy / sxx : 0;
  const error = sxx > 0 ? syy - (sxy * sxy) / sxx : syy;
  return { slope, intercept: (s.v - slope * s.t) / s.n, error: Math.max(0, error) };
}

/**
 * Where, down one column of the picture (`x`, a share of its width), the floor turns up into the
 * wall: the split of the column into two straight runs of the model's value that fits best, kept
 * only when it fits much better than one run and the lower run comes nearer (a larger inverse
 * depth) going down clearly faster than the upper one. The model rounds the crease, so the split
 * alone lands a little off it, and at a grazing view of the floor a hundredth of the picture is
 * centimeters on the floor: the runs are fitted again away from the rounded part and the crease is
 * where they cross. A share of the picture's height, or null.
 */
export function creaseAt(map: ValueMap, x: number, cfg = FLOOR_LINE): number | null {
  const rows = cfg.rows;
  const ts: number[] = [];
  const prefix: Sums[] = [{ n: 0, t: 0, v: 0, tt: 0, tv: 0, vv: 0 }];
  for (let i = 0; i < rows; i++) {
    const t = cfg.fromY + ((1 - cfg.fromY) * (i + 0.5)) / rows;
    const v = sampleMap(map, x, t);
    ts.push(t);
    const p = prefix[i];
    prefix.push({ n: p.n + 1, t: p.t + t, v: p.v + v, tt: p.tt + t * t, tv: p.tv + t * v, vv: p.vv + v * v });
  }
  const run = (a: number, b: number): Sums => {
    const [pa, pb] = [prefix[a], prefix[b]];
    return { n: pb.n - pa.n, t: pb.t - pa.t, v: pb.v - pa.v, tt: pb.tt - pa.tt, tv: pb.tv - pa.tv, vv: pb.vv - pa.vv };
  };
  const whole = lineFit(run(0, rows)).error;
  let best: { k: number; error: number; wall: number; floor: number } | null = null;
  for (let k = cfg.minRun; k <= rows - cfg.minRun; k++) {
    const wall = lineFit(run(0, k));
    const floor = lineFit(run(k, rows));
    const error = wall.error + floor.error;
    if (!best || error < best.error) best = { k, error, wall: wall.slope, floor: floor.slope };
  }
  if (!best || !(best.error <= cfg.maxFitShare * whole)) return null;
  if (!(best.floor > 0) || best.floor - best.wall < cfg.minCrease * best.floor) return null;
  const split = (ts[best.k - 1] + ts[best.k]) / 2;
  const margin = Math.ceil((cfg.blur * rows) / (1 - cfg.fromY));
  const half = Math.ceil(cfg.minRun / 2);
  if (best.k - margin < half || best.k + margin > rows - half) return split;
  const wall = lineFit(run(0, best.k - margin));
  const floor = lineFit(run(best.k + margin, rows));
  if (!(floor.slope - wall.slope > 0)) return split;
  const cross = (wall.intercept - floor.intercept) / (floor.slope - wall.slope);
  return Math.abs(cross - split) <= 2 * cfg.blur ? cross : split;
}

/** A wall found from its foot: its distance from the camera, how straight its foot came out, and the points. */
export interface FloorWall {
  /** From the camera to the wall, level and square to it (meters): what a tape measures. */
  distanceM: number;
  /** The spread of the foot's points about the line (root mean square, meters). */
  straightM: number;
  /** Columns with a crease, and the points of those the line kept. */
  creases: number;
  used: number;
}

/**
 * The wall in front of the camera from the creases of the picture's columns cast onto the floor
 * (`floorY`, session space). The line through the foot's points is the one most points lie on
 * (every pair proposes one), then fitted to those points. Null when too few agree.
 */
export function wallFromFloor(map: ValueMap, place: ArPlace, floorY: number, cfg = FLOOR_LINE): FloorWall | null {
  const points: [number, number][] = [];
  let creases = 0;
  for (let c = 0; c < cfg.columns; c++) {
    const x = cfg.fromX + ((cfg.toX - cfg.fromX) * c) / (cfg.columns - 1);
    const y = creaseAt(map, x, cfg);
    if (y === null) continue;
    creases++;
    const { origin: o, direction: d } = worldRay(place, x, y);
    if (d[1] >= -1e-6) continue;
    const s = (floorY - o[1]) / d[1];
    if (s > 0) points.push([o[0] + s * d[0], o[2] + s * d[2]]);
  }
  let best: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const line = lineThrough(points[i], points[j]);
      if (!line) continue;
      const near = points.filter((p) => Math.abs(offset(line, p)) <= cfg.lineToleranceM);
      if (near.length > best.length) best = near;
    }
  }
  if (best.length < cfg.minPoints) return null;
  const line = fitLine(best);
  const center = cameraCenter(place);
  const straightM = Math.sqrt(best.reduce((s, p) => s + offset(line, p) ** 2, 0) / best.length);
  return { distanceM: Math.abs(offset(line, [center[0], center[2]])), straightM, creases, used: best.length };
}

/** A line on the floor: a point on it and its unit normal. */
interface Line {
  at: [number, number];
  normal: [number, number];
}

function lineThrough(a: [number, number], b: [number, number]): Line | null {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const length = Math.hypot(dx, dz);
  return length > 1e-6 ? { at: a, normal: [-dz / length, dx / length] } : null;
}

const offset = (line: Line, p: [number, number]) =>
  (p[0] - line.at[0]) * line.normal[0] + (p[1] - line.at[1]) * line.normal[1];

/** The line through points that leaves the least spread across it (their main direction). */
function fitLine(points: readonly [number, number][]): Line {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const mz = points.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0;
  let sxz = 0;
  let szz = 0;
  for (const [x, z] of points) {
    sxx += (x - mx) ** 2;
    sxz += (x - mx) * (z - mz);
    szz += (z - mz) ** 2;
  }
  const angle = Math.atan2(2 * sxz, sxx - szz) / 2;
  return { at: [mx, mz], normal: [-Math.sin(angle), Math.cos(angle)] };
}

/** A mark of the photo depth test: the photo fitted to the hits, and the wall found from its foot. */
export interface PhotoTestMark extends PhotoMarkSummary {
  /** ARCore's floor height when the picture was taken (session space), or null when not found. */
  floorY: number | null;
  floor: FloorWall | null;
}

/** The wall found from its foot as a depth mark, so it gets the tape's error and a verdict like the photo's. */
export function floorAsMark(mark: PhotoTestMark, cfg = FLOOR_LINE): DepthMarkSummary {
  return {
    frames: 1,
    depthM: mark.floor?.distanceM ?? null,
    noiseM: null,
    hitM: mark.hitM,
    flatM: mark.floor?.straightM ?? null,
    validShare: mark.floor ? mark.floor.used / cfg.columns : 0,
  };
}

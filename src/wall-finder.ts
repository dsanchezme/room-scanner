import type { Vec3 } from './hull';
import type { SurfaceHit } from './surface';

/**
 * Walls and corners found while a room is traced, from the surfaces the AR tracking hits (pure).
 *
 * While the user traces a room, a grid of rays from the camera is hit-tested every frame
 * (`ar-session.ts`, `surface.ts`); each hit comes with the surface's normal. The hits on upright
 * surfaces above the floor are kept, thinned to one per small cell (`WallHits`). Seen from above
 * they pile up along the walls, so each wall is a straight line through many of them whose
 * normals agree (`findWalls`, RANSAC: lines through pairs of hits, the one most hits agree with
 * is fitted again by least squares and taken, its hits removed, and so on). Upright surfaces that
 * stay low (a sofa's back, a counter's front) are not walls. A corner is where two walls that are
 * not near parallel meet (`findCorners`), near the end of at least one of them: even when
 * furniture hides it, the walls run on towards it. A column's faces are short walls of their own,
 * so the steps round it come out as corners too.
 *
 * The trace offers a found corner when the aim comes near it (`snapCorner`): one tap takes it.
 * Aiming by hand stays for whatever was not found. Found corners are estimates from the tracking,
 * as every traced corner is: nothing here is a tape measurement.
 */

export const FINDER = {
  /** Hits lower than this above the floor (meters) are skirting boards and clutter. */
  minHeightM: 0.3,
  /** A hit's normal within this of level (degrees) is on an upright surface. */
  maxNormalTiltDeg: 30,
  /** Hits are thinned to one per cell this wide across the floor (meters)… */
  cellM: 0.05,
  /** …and this tall. */
  cellHeightM: 0.1,
  /** Cells kept at most: the oldest are dropped first. */
  maxHits: 6000,
  /** A hit this close to a wall's line (meters)… */
  inlierM: 0.04,
  /** …with its normal within this of the wall's (degrees) is on that wall. */
  normalAgreeDeg: 30,
  /** Lines tried for each wall found. */
  tries: 300,
  /** Two hits closer than this (meters) give too loose a line to try. */
  minPairM: 0.3,
  /** A wall needs this many hits… */
  minHits: 20,
  /** …this long a stretch seen (meters): a column's face is about this narrow… */
  minLengthM: 0.25,
  /** …and to reach this high above the floor (meters): lower, it is furniture. */
  minTopM: 1.2,
  /** Walls looked for at most. */
  maxWalls: 16,
  /** Two walls closer than this to parallel (degrees) meet too far off to be one corner. */
  minCornerAngleDeg: 30,
  /** A corner may lie this far past what was seen of each wall (meters): furniture hides it. */
  reachM: 1.5,
  /** …and must lie within this of an end of at least one of its two walls (meters). */
  endM: 0.3,
  /** Two corners closer than this (meters) are one. */
  mergeM: 0.15,
  /** The aim this close to a found corner, seen from above (meters), takes it. */
  snapM: 0.3,
};

/** A hit on an upright surface, seen from above: where it is, its height and its level normal. */
export interface WallPoint {
  x: number;
  z: number;
  y: number;
  nx: number;
  nz: number;
}

/** A wall found from the hits: a line on the floor, seen from above. */
export interface FoundWall {
  /** A point on the line (the middle of its hits) and its unit direction. */
  at: [number, number];
  dir: [number, number];
  /** The unit normal, facing the side the hits were seen from (into the room). */
  normal: [number, number];
  /** What was seen of it, along `dir` from `at` (meters). */
  from: number;
  to: number;
  /** Its hits, and the highest of them above the floor (meters). */
  hits: number;
  topM: number;
}

/** A corner where two found walls meet, on the floor. */
export interface FoundCorner {
  point: Vec3;
  /** The two walls, as indices into the list `findCorners` was given. */
  walls: [number, number];
}

/**
 * The hits on upright surfaces above the floor, thinned to one per cell, the newest kept. Fed a
 * frame's hits at a time while tracing.
 */
export class WallHits {
  private readonly cells = new Map<string, WallPoint>();

  constructor(private readonly cfg = FINDER) {}

  /** Adds a frame's hits, with the floor at `floorY`. */
  add(hits: readonly SurfaceHit[], floorY: number) {
    const cfg = this.cfg;
    const maxUp = Math.sin(cfg.maxNormalTiltDeg * DEG);
    for (const { p, n } of hits) {
      if (Math.abs(n[1]) > maxUp || p[1] - floorY < cfg.minHeightM) continue;
      const level = Math.hypot(n[0], n[2]);
      if (!(level > 1e-6)) continue;
      const key = `${Math.round(p[0] / cfg.cellM)},${Math.round(p[1] / cfg.cellHeightM)},${Math.round(p[2] / cfg.cellM)}`;
      // The newest hit of a cell goes last, so the oldest cells are dropped first.
      this.cells.delete(key);
      this.cells.set(key, { x: p[0], z: p[2], y: p[1], nx: n[0] / level, nz: n[2] / level });
      if (this.cells.size > cfg.maxHits) this.cells.delete(this.cells.keys().next().value!);
    }
  }

  get size(): number {
    return this.cells.size;
  }

  points(): WallPoint[] {
    return [...this.cells.values()];
  }

  clear() {
    this.cells.clear();
  }
}

/** The walls among the points, strongest first, with the floor at `floorY`. */
export function findWalls(points: readonly WallPoint[], floorY: number, cfg = FINDER): FoundWall[] {
  const walls: FoundWall[] = [];
  let left = [...points];
  const random = seeded(1);
  for (let round = 0; round < cfg.maxWalls * 3 && walls.length < cfg.maxWalls; round++) {
    if (left.length < cfg.minHits) break;
    const best = bestLine(left, random, cfg);
    if (!best) break;
    const fitted = fitLine(best.inliers);
    const inliers = left.filter((p) => onLine(p, fitted.at, fitted.normal, cfg));
    const wall = inliers.length >= cfg.minHits ? describe(inliers, fitted, floorY) : null;
    if (wall && wall.to - wall.from >= cfg.minLengthM && wall.topM >= cfg.minTopM) walls.push(wall);
    // Taken or not (furniture), these hits are done with.
    const used = new Set(inliers.length ? inliers : best.inliers);
    left = left.filter((p) => !used.has(p));
  }
  return walls;
}

/** The corners where the walls meet, on the floor at `floorY`. */
export function findCorners(walls: readonly FoundWall[], floorY: number, cfg = FINDER): FoundCorner[] {
  const corners: FoundCorner[] = [];
  const minSin = Math.sin(cfg.minCornerAngleDeg * DEG);
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const [a, b] = [walls[i], walls[j]];
      const sin = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
      if (Math.abs(sin) < minSin) continue;
      // Where the two lines cross: a.at + s·a.dir = b.at + t·b.dir.
      const [dx, dz] = [b.at[0] - a.at[0], b.at[1] - a.at[1]];
      const s = (dx * b.dir[1] - dz * b.dir[0]) / sin;
      const t = (dx * a.dir[1] - dz * a.dir[0]) / sin;
      const within = (w: FoundWall, u: number) => u >= w.from - cfg.reachM && u <= w.to + cfg.reachM;
      const atEnd = (w: FoundWall, u: number) => u <= w.from + cfg.endM || u >= w.to - cfg.endM;
      if (!within(a, s) || !within(b, t) || !(atEnd(a, s) || atEnd(b, t))) continue;
      const point: Vec3 = [a.at[0] + s * a.dir[0], floorY, a.at[1] + s * a.dir[1]];
      if (corners.some((c) => Math.hypot(c.point[0] - point[0], c.point[2] - point[2]) < cfg.mergeM)) continue;
      corners.push({ point, walls: [i, j] });
    }
  }
  return corners;
}

/** The found corner nearest the aim (seen from above), if one is close enough to take. */
export function snapCorner(aim: Vec3, corners: readonly FoundCorner[], cfg = FINDER): FoundCorner | null {
  let best: FoundCorner | null = null;
  let bestD = cfg.snapM;
  for (const c of corners) {
    const d = Math.hypot(c.point[0] - aim[0], c.point[2] - aim[2]);
    if (d <= bestD) [best, bestD] = [c, d];
  }
  return best;
}

const DEG = Math.PI / 180;

/** Whether a point is on the line through `at` with unit `normal`, and faces the same way. */
function onLine(p: WallPoint, at: [number, number], normal: [number, number], cfg: typeof FINDER): boolean {
  const off = (p.x - at[0]) * normal[0] + (p.z - at[1]) * normal[1];
  return Math.abs(off) <= cfg.inlierM && p.nx * normal[0] + p.nz * normal[1] >= Math.cos(cfg.normalAgreeDeg * DEG);
}

/** The line through two points that most points agree with (RANSAC), with those points. */
function bestLine(
  points: readonly WallPoint[],
  random: () => number,
  cfg: typeof FINDER,
): { inliers: WallPoint[] } | null {
  const agree = Math.cos(cfg.normalAgreeDeg * DEG);
  let best: WallPoint[] = [];
  for (let k = 0; k < cfg.tries; k++) {
    const p = points[Math.floor(random() * points.length)];
    const q = points[Math.floor(random() * points.length)];
    const length = Math.hypot(q.x - p.x, q.z - p.z);
    if (length < cfg.minPairM) continue;
    // The line's normal, turned to face the way the two hits do.
    let normal: [number, number] = [-(q.z - p.z) / length, (q.x - p.x) / length];
    if (normal[0] * p.nx + normal[1] * p.nz < 0) normal = [-normal[0], -normal[1]];
    if (normal[0] * p.nx + normal[1] * p.nz < agree || normal[0] * q.nx + normal[1] * q.nz < agree) continue;
    const inliers = points.filter((r) => onLine(r, [p.x, p.z], normal, cfg));
    if (inliers.length > best.length) best = inliers;
  }
  return best.length ? { inliers: best } : null;
}

/** The least-squares line through points (seen from above), its normal facing the way theirs do. */
function fitLine(points: readonly WallPoint[]): { at: [number, number]; normal: [number, number] } {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const mz = points.reduce((s, p) => s + p.z, 0) / n;
  let [sxx, sxz, szz, nx, nz] = [0, 0, 0, 0, 0];
  for (const p of points) {
    const [dx, dz] = [p.x - mx, p.z - mz];
    sxx += dx * dx;
    sxz += dx * dz;
    szz += dz * dz;
    nx += p.nx;
    nz += p.nz;
  }
  // The direction of most spread (the main axis of the 2 × 2 covariance), and the normal across it.
  const angle = Math.atan2(2 * sxz, sxx - szz) / 2;
  let normal: [number, number] = [-Math.sin(angle), Math.cos(angle)];
  if (normal[0] * nx + normal[1] * nz < 0) normal = [-normal[0], -normal[1]];
  return { at: [mx, mz], normal };
}

/** A wall from its hits and fitted line: where it is, its direction and what of it was seen. */
function describe(
  points: readonly WallPoint[],
  line: { at: [number, number]; normal: [number, number] },
  floorY: number,
): FoundWall {
  const n = points.length;
  const at: [number, number] = [points.reduce((s, p) => s + p.x, 0) / n, points.reduce((s, p) => s + p.z, 0) / n];
  const dir: [number, number] = [line.normal[1], -line.normal[0]];
  let [from, to, top] = [Infinity, -Infinity, -Infinity];
  for (const p of points) {
    const u = (p.x - at[0]) * dir[0] + (p.z - at[1]) * dir[1];
    from = Math.min(from, u);
    to = Math.max(to, u);
    top = Math.max(top, p.y);
  }
  return { at, dir, normal: line.normal, from, to, hits: n, topM: top - floorY };
}

/** A small seeded random generator (mulberry32): the same hits always give the same walls. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

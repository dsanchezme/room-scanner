import type { Vec3 } from './hull';
import type { RoomCloud } from './room-points';

/**
 * A room's floor, ceiling and walls from its points (`room-points.ts`), for processing a room on
 * the phone. Pure.
 *
 * The session's Y axis is the vertical (AR tracking follows gravity), so only the walls'
 * direction has to be found. Then:
 *
 * 1. Floor: the lowest strong level of points facing up (AR hits on the floor), or of all points
 *    well below the cameras. Ceiling: the highest strong level above the cameras. A tape height
 *    replaces the ceiling when there is one.
 * 2. Walls' direction: the turn about Y that makes the points between knee and head height pile
 *    up most along the axes (as the PC engine does, `engine/src/walls.ts`).
 * 3. Candidate walls: along each axis, every strong peak of the points' coordinate is a plane;
 *    planes that do not reach most of the way up and are short are furniture, not walls.
 * 4. The candidate planes cut the floor into cells. The room is the cells grown from where the
 *    cameras walked, crossing only edges that no wall stands on, into cells seen to be empty
 *    (rays from each camera to its points cross them). Rooms of any rectilinear shape (an L, a
 *    T, a notch for a column) come out, with every wall exactly on a fitted plane.
 * 5. The outline is the border of those cells, counter-clockwise, turned so the room's longer
 *    side runs along X and centered, as in the PC engine's models (`model-format.ts`).
 *
 * Walls that are not at right angles to the others come out as steps; such rooms are rare.
 */

export class RoomLayoutError extends Error {
  constructor(readonly code: 'noFloor' | 'wallsNotFound') {
    super(code);
  }
}

export interface RoomLayout {
  /** Floor and ceiling heights in session space, meters. */
  floorY: number;
  ceilingY: number;
  /** False when no ceiling was found and its height was guessed from the highest points. */
  ceilingSeen: boolean;
  /** Whether the height is a tape value. */
  heightTaped: boolean;
  /** Whether the walls were placed with the floor's edge (plain walls gave too few points). */
  wallsFromFloor: boolean;
  /** Share of the outline's length that points stand on (0–1): how surely the walls are where drawn. */
  wallSupport: number;
  /** Turn about Y from session space to the model frame, radians (`toModel`). */
  angle: number;
  /** The model frame's origin on the floor, in the turned coordinates. */
  center: [number, number];
  /** Room outline in the model frame (x z, meters), counter-clockwise. */
  outline: [number, number][];
  /**
   * A sloping ceiling (traced rooms only): its height above the floor at each point of
   * `outline` (meters); `ceilingY` is then its highest point. Missing for a flat ceiling.
   */
  cornerHeights?: number[];
}

export const LAYOUT = {
  /** Histogram bins for floor, ceiling and walls, meters. */
  bin: 0.02,
  /** Points within this much of a level or plane belong to it, meters. */
  band: 0.04,
  /** The floor lies at least this far below the cameras (meters)… */
  minEyeHeight: 0.5,
  /** …and at most this far. */
  maxEyeHeight: 2.2,
  /** Walls are looked for between these heights above the floor (and below the ceiling by the second). */
  wallBandLow: 0.3,
  wallBandTopMargin: 0.25,
  /** Fewest points, and share of the strongest peak, for a wall plane. */
  minWallPoints: 6,
  wallPeakShare: 0.1,
  /** Planes closer than this (meters) are one. */
  mergeM: 0.12,
  /** A wall plane must be backed along at least this much of its length (meters). */
  minSupportM: 0.4,
  /** Support is counted in steps this long along a plane (meters). */
  supportStep: 0.1,
  /** A plane reaching less than this share of the height, and shorter than `tallSupportM`, is furniture. */
  wallReach: 0.8,
  tallSupportM: 1.2,
  /** Free-space grid, meters, and the stretch before each point left out (the point's own surface). */
  cell: 0.05,
  rayStop: 0.1,
  /** A cell is seen empty when this share of it is crossed by rays. */
  minFree: 0.2,
  /** An edge is a wall when points back this share of it. */
  wallEdge: 0.5,
  /** Fewer square meters is not a room. */
  minArea: 1.5,
  /** Below this share of the outline backed by points, the floor's edge is tried too. */
  minSupport: 0.6,
} as const;

const quantile = (sorted: ArrayLike<number>, q: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
const sortedOf = (values: ArrayLike<number>) => Float64Array.from(values).sort();

/** Peaks of a histogram of `values` (`bin` wide), lightly smoothed: their centers and heights. */
export function histogramPeaks(values: ArrayLike<number>, bin: number): { at: number; count: number }[] {
  if (!values.length) return [];
  const sorted = sortedOf(values);
  const lo = sorted[0] - 2 * bin;
  const n = Math.max(3, Math.ceil((sorted[sorted.length - 1] - lo) / bin) + 3);
  const counts = new Float64Array(n);
  for (const v of sorted) counts[Math.min(n - 1, Math.floor((v - lo) / bin))]++;
  const h = counts.map((c, i) => (i > 0 && i < n - 1 ? (counts[i - 1] + 2 * c + counts[i + 1]) / 4 : c / 2));
  const peaks: { at: number; count: number }[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (h[i] > 0 && h[i] >= h[i - 1] && h[i] > h[i + 1]) {
      // Points round the peak, not the smoothed bins, say how many lie on it.
      peaks.push({ at: lo + (i + 0.5) * bin, count: counts[i - 1] + counts[i] + counts[i + 1] });
    }
  }
  return peaks;
}

/** The median of the values within `band` of `at`, or `at` when none are. */
function refine(values: ArrayLike<number>, at: number, band: number): number {
  const near: number[] = [];
  for (let i = 0; i < values.length; i++) if (Math.abs(values[i] - at) <= band) near.push(values[i]);
  return near.length ? quantile(sortedOf(near), 0.5) : at;
}

/** A strong level among `values`: the lowest (or highest) peak holding enough of them. */
function strongLevel(values: number[], lowest: boolean, minCount: number, share: number): number | null {
  const peaks = histogramPeaks(values, LAYOUT.bin);
  if (!peaks.length) return null;
  const top = Math.max(...peaks.map((p) => p.count));
  const strong = peaks.filter((p) => p.count >= Math.max(minCount, share * top));
  if (!strong.length) return null;
  const pick = lowest ? strong[0] : strong[strong.length - 1];
  return refine(values, pick.at, LAYOUT.band);
}

/** Floor height: the lowest strong level of upward hits, or of points well below the cameras. */
export function findFloor(cloud: RoomCloud, cameraYs: readonly number[]): number {
  const eye = quantile(sortedOf(cameraYs), 0.5);
  const inRange = (y: number) => y <= eye - LAYOUT.minEyeHeight && y >= eye - LAYOUT.maxEyeHeight;
  const up: number[] = [];
  const low: number[] = [];
  const { points: p, normals: n } = cloud;
  for (let i = 0; i < p.length; i += 3) {
    const y = p[i + 1];
    if (!inRange(y)) continue;
    if (n[i + 1] > 0.85) up.push(y);
    low.push(y);
  }
  const level = (up.length >= 12 ? strongLevel(up, true, 5, 0.1) : null) ?? strongLevel(low, true, 8, 0.25);
  if (level == null) throw new RoomLayoutError('noFloor');
  return level;
}

/** Ceiling height and whether it was seen: the highest strong level above the cameras. */
export function findCeiling(
  cloud: RoomCloud,
  cameraYs: readonly number[],
  floorY: number,
): { y: number; seen: boolean } {
  const top = Math.max(...cameraYs);
  const down: number[] = [];
  const high: number[] = [];
  const all: number[] = [];
  const { points: p, normals: n } = cloud;
  for (let i = 0; i < p.length; i += 3) {
    const y = p[i + 1];
    if (y <= floorY) continue;
    all.push(y);
    if (y < top + 0.15 || y > floorY + 6) continue;
    if (n[i + 1] < -0.85) down.push(y);
    high.push(y);
  }
  const level = (down.length >= 8 ? strongLevel(down, false, 4, 0.1) : null) ?? strongLevel(high, false, 8, 0.25);
  if (level != null) return { y: level, seen: true };
  // Not seen: the highest points (walls reach up to it), at least a little above the cameras.
  const guess = all.length ? quantile(sortedOf(all), 0.99) : top + 0.3;
  return { y: Math.max(guess, top + 0.3), seen: false };
}

/**
 * The turn about Y (radians, in [0, 90°)) that lines the walls up with the axes: the one under
 * which the points pile up most along them (largest sum of squared histogram counts).
 */
export function wallAngle(xs: ArrayLike<number>, zs: ArrayLike<number>): number {
  if (xs.length < 20) return 0;
  const cx = quantile(sortedOf(xs), 0.5);
  const cz = quantile(sortedOf(zs), 0.5);
  const radii = sortedOf(Array.from(xs, (x, i) => Math.hypot(x - cx, zs[i] - cz)));
  const r = quantile(radii, 0.95) || 1;
  const bins = Math.max(50, Math.min(400, Math.round((2 * r) / LAYOUT.bin)));
  const size = (2 * r) / bins;
  const u = new Float64Array(bins);
  const v = new Float64Array(bins);
  const peakedness = (rad: number) => {
    u.fill(0);
    v.fill(0);
    const [c, s] = [Math.cos(rad), Math.sin(rad)];
    for (let i = 0; i < xs.length; i++) {
      const [dx, dz] = [xs[i] - cx, zs[i] - cz];
      const iu = Math.floor((c * dx + s * dz + r) / size);
      const iv = Math.floor((-s * dx + c * dz + r) / size);
      if (iu >= 0 && iu < bins) u[iu]++;
      if (iv >= 0 && iv < bins) v[iv]++;
    }
    let sum = 0;
    for (let k = 0; k < bins; k++) sum += u[k] * u[k] + v[k] * v[k];
    return sum;
  };
  const deg = Math.PI / 180;
  let best = 0;
  let bestValue = -1;
  for (let a = 0; a < 90; a += 0.5) {
    const value = peakedness(a * deg);
    if (value > bestValue) [best, bestValue] = [a * deg, value];
  }
  const coarse = best;
  for (let a = -0.5; a <= 0.5; a += 0.05) {
    const value = peakedness(coarse + a * deg);
    if (value > bestValue) [best, bestValue] = [coarse + a * deg, value];
  }
  return ((best % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
}

/** A candidate wall plane across one axis, with the points that back it. */
export interface WallLine {
  /** Where it crosses its axis, meters (turned coordinates). */
  at: number;
  /** The other coordinate of every point on it, sorted. */
  along: Float64Array;
  /** Meters of its length backed by points. */
  support: number;
  /** How high its points reach above the floor (95th percentile), meters. */
  reach: number;
  count: number;
}

/** Points in turned coordinates: `a` across the axis being searched, `b` along it, `y` above the floor. */
interface AxisPoints {
  a: Float64Array;
  b: Float64Array;
  y: Float64Array;
}

/** How many meters of `sorted` values are covered at `step` resolution (a step counts with one point). */
function coverage(sorted: ArrayLike<number>, step: number, from = -Infinity, to = Infinity): number {
  let covered = 0;
  let last = -Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i];
    if (v < from || v > to) continue;
    const cell = Math.floor(v / step);
    if (cell !== last) {
      covered++;
      last = cell;
    }
  }
  return covered * step;
}

/** Candidate wall planes across one axis: peaks of the points' coordinate, merged and backed. */
export function wallLines(pts: AxisPoints, height: number): WallLine[] {
  const peaks = histogramPeaks(pts.a, LAYOUT.bin);
  if (!peaks.length) return [];
  const top = Math.max(...peaks.map((p) => p.count));
  const strong = peaks
    .filter((p) => p.count >= Math.max(LAYOUT.minWallPoints, LAYOUT.wallPeakShare * top))
    .sort((x, y) => y.count - x.count);
  const kept: { at: number; count: number }[] = [];
  for (const p of strong) if (kept.every((k) => Math.abs(k.at - p.at) > LAYOUT.mergeM)) kept.push(p);
  const lines: WallLine[] = [];
  for (const { at: peak } of kept) {
    const at = refine(pts.a, peak, LAYOUT.band);
    const along: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < pts.a.length; i++) {
      if (Math.abs(pts.a[i] - at) > LAYOUT.band + 0.01) continue;
      along.push(pts.b[i]);
      ys.push(pts.y[i]);
    }
    const sorted = sortedOf(along);
    const support = coverage(sorted, LAYOUT.supportStep);
    if (support < LAYOUT.minSupportM) continue;
    lines.push({ at, along: sorted, support, reach: quantile(sortedOf(ys), 0.95), count: along.length });
  }
  if (!lines.length) return [];
  // Furniture (a wardrobe's doors, a bed's side) stands well short of the ceiling and is short;
  // the outermost planes stay whatever they are, since nothing lies beyond a room's walls.
  const lo = Math.min(...lines.map((l) => l.at));
  const hi = Math.max(...lines.map((l) => l.at));
  return lines
    .filter(
      (l) => l.at === lo || l.at === hi || l.reach >= LAYOUT.wallReach * height || l.support >= LAYOUT.tallSupportM,
    )
    .sort((x, y) => x.at - y.at);
}

/**
 * The outer edge of a flat surface's points (x z pairs): the cells of a 5 cm grid holding points,
 * small gaps closed, the biggest patch with its holes filled; the centers of its border cells.
 */
export function flatBoundary(xz: readonly number[], cell = LAYOUT.cell): [number, number][] {
  if (xz.length < 40) return [];
  const xs = sortedOf(xz.filter((_, k) => k % 2 === 0));
  const zs = sortedOf(xz.filter((_, k) => k % 2 === 1));
  const x0 = xs[0] - 3 * cell;
  const z0 = zs[0] - 3 * cell;
  const nx = Math.ceil((xs[xs.length - 1] - x0) / cell) + 4;
  const nz = Math.ceil((zs[zs.length - 1] - z0) / cell) + 4;
  if (nx * nz > 4_000_000) return [];
  let grid = new Uint8Array(nx * nz);
  for (let k = 0; k + 1 < xz.length; k += 2) {
    grid[Math.floor((xz[k + 1] - z0) / cell) * nx + Math.floor((xz[k] - x0) / cell)] = 1;
  }
  // Closing: hits on a floor are a few centimeters apart, not touching.
  const morph = (g: Uint8Array, grow: boolean, r: number) => {
    const out = new Uint8Array(g.length);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        let any = false;
        let all = true;
        for (let dj = -r; dj <= r; dj++) {
          for (let di = -r; di <= r; di++) {
            const a = i + di;
            const b = j + dj;
            const v = a >= 0 && b >= 0 && a < nx && b < nz ? g[b * nx + a] : 0;
            any ||= v === 1;
            all &&= v === 1;
          }
        }
        out[j * nx + i] = (grow ? any : all) ? 1 : 0;
      }
    }
    return out;
  };
  grid = morph(morph(grid, true, 2), false, 2);
  // The biggest patch.
  const label = new Int32Array(nx * nz).fill(-1);
  let best = { id: -1, size: 0 };
  for (let start = 0; start < grid.length; start++) {
    if (!grid[start] || label[start] >= 0) continue;
    const queue = [start];
    label[start] = start;
    let size = 0;
    while (queue.length) {
      const c = queue.pop()!;
      size++;
      const i = c % nx;
      const j = Math.floor(c / nx);
      for (const [a, b] of [
        [i - 1, j],
        [i + 1, j],
        [i, j - 1],
        [i, j + 1],
      ]) {
        if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
        const m = b * nx + a;
        if (grid[m] && label[m] < 0) {
          label[m] = start;
          queue.push(m);
        }
      }
    }
    if (size > best.size) best = { id: start, size };
  }
  const patch = fillHoles(
    Uint8Array.from(label, (l) => (l === best.id ? 1 : 0)),
    nx,
    nz,
  );
  const out: [number, number][] = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      if (!patch[j * nx + i]) continue;
      const edge =
        i === 0 ||
        j === 0 ||
        i === nx - 1 ||
        j === nz - 1 ||
        !patch[j * nx + i - 1] ||
        !patch[j * nx + i + 1] ||
        !patch[(j - 1) * nx + i] ||
        !patch[(j + 1) * nx + i];
      if (edge) out.push([x0 + (i + 0.5) * cell, z0 + (j + 0.5) * cell]);
    }
  }
  return out;
}

/** Marks the cells of a grid crossed by the segment from (u0, v0) to (u1, v1). */
function markRay(free: Uint8Array, grid: Lattice, u0: number, v0: number, u1: number, v1: number) {
  const length = Math.hypot(u1 - u0, v1 - v0);
  const steps = Math.ceil(length / (grid.cell / 2));
  for (let s = 0; s <= steps; s++) {
    const t = steps ? s / steps : 0;
    const i = Math.floor((u0 + t * (u1 - u0) - grid.u0) / grid.cell);
    const j = Math.floor((v0 + t * (v1 - v0) - grid.v0) / grid.cell);
    if (i >= 0 && j >= 0 && i < grid.nu && j < grid.nv) free[j * grid.nu + i] = 1;
  }
}

interface Lattice {
  u0: number;
  v0: number;
  cell: number;
  nu: number;
  nv: number;
}

/** The share of a wall plane's stretch [from, to] backed by its points. */
function edgeSupport(line: WallLine, from: number, to: number): number {
  const length = to - from;
  if (length <= 0) return 0;
  return Math.min(1, coverage(line.along, LAYOUT.supportStep, from, to) / Math.max(LAYOUT.supportStep, length));
}

/** Inputs of `roomCells`: planes across U and V, and the points in turned coordinates. */
export interface CellInput {
  us: readonly WallLine[];
  vs: readonly WallLine[];
  /** Rays from cameras to points, turned: [u0, v0, u1, v1] each. */
  rays: Float64Array;
  /** Where the cameras were, turned (u v pairs). */
  cameras: Float64Array;
  /** Points seen on the floor, turned (u v pairs): the room's floor is there. */
  floor: Float64Array;
}

/** Which cells of the planes' lattice make the room (`inside[j * (us.length − 1) + i]`). */
export function roomCells(input: CellInput): Uint8Array {
  const { us, vs } = input;
  const nu = us.length - 1;
  const nv = vs.length - 1;
  const u0 = us[0].at;
  const v0 = vs[0].at;
  const grid: Lattice = {
    u0,
    v0,
    cell: LAYOUT.cell,
    nu: Math.max(1, Math.ceil((us[nu].at - u0) / LAYOUT.cell)),
    nv: Math.max(1, Math.ceil((vs[nv].at - v0) / LAYOUT.cell)),
  };
  const free = new Uint8Array(grid.nu * grid.nv);
  const r = input.rays;
  for (let k = 0; k + 3 < r.length; k += 4) {
    const [a, b, c, d] = [r[k], r[k + 1], r[k + 2], r[k + 3]];
    const length = Math.hypot(c - a, d - b);
    if (length <= LAYOUT.rayStop) continue;
    const t = (length - LAYOUT.rayStop) / length;
    markRay(free, grid, a, b, a + t * (c - a), b + t * (d - b));
  }
  for (let k = 0; k + 1 < input.floor.length; k += 2)
    markRay(free, grid, input.floor[k], input.floor[k + 1], input.floor[k], input.floor[k + 1]);
  // Share of each lattice cell seen empty.
  const cellOf = (value: number, lines: readonly WallLine[]) => {
    for (let i = 0; i < lines.length - 1; i++) if (value < lines[i + 1].at) return i;
    return lines.length - 2;
  };
  const freeCount = new Float64Array(nu * nv);
  const total = new Float64Array(nu * nv);
  for (let j = 0; j < grid.nv; j++) {
    const cj = cellOf(v0 + (j + 0.5) * grid.cell, vs);
    for (let i = 0; i < grid.nu; i++) {
      const ci = cellOf(u0 + (i + 0.5) * grid.cell, us);
      total[cj * nu + ci]++;
      freeCount[cj * nu + ci] += free[j * grid.nu + i];
    }
  }
  const seenFree = (c: number) => total[c] > 0 && freeCount[c] / total[c] >= LAYOUT.minFree;
  // Seeds: cells the cameras stood in.
  const inside = new Uint8Array(nu * nv);
  const queue: number[] = [];
  const cams = input.cameras;
  for (let k = 0; k + 1 < cams.length; k += 2) {
    const [u, v] = [cams[k], cams[k + 1]];
    if (u <= u0 || v <= v0 || u >= us[nu].at || v >= vs[nv].at) continue;
    const c = cellOf(v, vs) * nu + cellOf(u, us);
    if (!inside[c]) {
      inside[c] = 1;
      queue.push(c);
    }
  }
  // Grow across edges no wall stands on, into cells seen empty.
  while (queue.length) {
    const c = queue.pop()!;
    const i = c % nu;
    const j = Math.floor(c / nu);
    const tryCell = (ni: number, nj: number, wall: number) => {
      if (ni < 0 || nj < 0 || ni >= nu || nj >= nv) return;
      const n = nj * nu + ni;
      if (inside[n] || wall >= LAYOUT.wallEdge || !seenFree(n)) return;
      inside[n] = 1;
      queue.push(n);
    };
    tryCell(i - 1, j, edgeSupport(us[i], vs[j].at, vs[j + 1].at));
    tryCell(i + 1, j, edgeSupport(us[i + 1], vs[j].at, vs[j + 1].at));
    tryCell(i, j - 1, edgeSupport(vs[j], us[i].at, us[i + 1].at));
    tryCell(i, j + 1, edgeSupport(vs[j + 1], us[i].at, us[i + 1].at));
  }
  return fillHoles(inside, nu, nv);
}

/** Cells enclosed by the room (not reachable from the lattice's border) become part of it. */
function fillHoles(inside: Uint8Array, nu: number, nv: number): Uint8Array {
  const outside = new Uint8Array(nu * nv);
  const queue: number[] = [];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const c = j * nu + i;
      if ((i === 0 || j === 0 || i === nu - 1 || j === nv - 1) && !inside[c]) {
        outside[c] = 1;
        queue.push(c);
      }
    }
  }
  while (queue.length) {
    const c = queue.pop()!;
    const i = c % nu;
    const j = Math.floor(c / nu);
    for (const [ni, nj] of [
      [i - 1, j],
      [i + 1, j],
      [i, j - 1],
      [i, j + 1],
    ]) {
      if (ni < 0 || nj < 0 || ni >= nu || nj >= nv) continue;
      const n = nj * nu + ni;
      if (!inside[n] && !outside[n]) {
        outside[n] = 1;
        queue.push(n);
      }
    }
  }
  return Uint8Array.from(outside, (o) => (o ? 0 : 1));
}

/**
 * The border of the inside cells as a polygon (lattice coordinates u v), counter-clockwise,
 * without points in the middle of straight runs. The longest loop when the cells make several.
 */
export function traceOutline(inside: Uint8Array, us: readonly number[], vs: readonly number[]): [number, number][] {
  const nu = us.length - 1;
  const nv = vs.length - 1;
  const at = (i: number, j: number) => i >= 0 && j >= 0 && i < nu && j < nv && inside[j * nu + i] === 1;
  // Directed border edges with the room on their left, between lattice vertices (i, j).
  const edges = new Map<string, [number, number][]>();
  const add = (a: [number, number], b: [number, number]) => {
    const key = `${a[0]},${a[1]}`;
    const list = edges.get(key) ?? [];
    list.push(b);
    edges.set(key, list);
  };
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      if (!at(i, j)) continue;
      if (!at(i, j - 1)) add([i, j], [i + 1, j]);
      if (!at(i + 1, j)) add([i + 1, j], [i + 1, j + 1]);
      if (!at(i, j + 1)) add([i + 1, j + 1], [i, j + 1]);
      if (!at(i - 1, j)) add([i, j + 1], [i, j]);
    }
  }
  const loops: [number, number][][] = [];
  while (edges.size) {
    const [startKey] = edges.keys();
    const start = startKey.split(',').map(Number) as [number, number];
    const loop: [number, number][] = [start];
    let current = start;
    let previous: [number, number] | null = null;
    for (let guard = 0; guard < 100000; guard++) {
      const key = `${current[0]},${current[1]}`;
      const options = edges.get(key);
      if (!options?.length) break;
      // At a vertex where two cells only touch corners, turn left first, so loops stay simple.
      let pick = 0;
      if (options.length > 1 && previous) {
        const dir = [current[0] - previous[0], current[1] - previous[1]];
        pick = options.findIndex((o) => (o[0] - current[0]) * -dir[1] + (o[1] - current[1]) * dir[0] > 0);
        if (pick < 0) pick = 0;
      }
      const next = options.splice(pick, 1)[0];
      if (!options.length) edges.delete(key);
      previous = current;
      current = next;
      if (current[0] === start[0] && current[1] === start[1]) break;
      loop.push(current);
    }
    loops.push(loop);
  }
  if (!loops.length) return [];
  const best = loops.sort((a, b) => b.length - a.length)[0];
  return simplify(best.map(([i, j]) => [us[i], vs[j]]));
}

/** Drops points in the middle of straight runs of an axis-aligned polygon. */
function simplify(poly: [number, number][]): [number, number][] {
  const n = poly.length;
  return poly.filter((p, k) => {
    const a = poly[(k + n - 1) % n];
    const b = poly[(k + 1) % n];
    return !((a[0] === p[0] && p[0] === b[0]) || (a[1] === p[1] && p[1] === b[1]));
  });
}

/**
 * Share of an axis-aligned outline's length (turned coordinates) with wall points on it: each
 * 10 cm stretch counts when a point lies within 6 cm of it.
 */
export function outlineSupport(outline: readonly [number, number][], points: readonly [number, number][]): number {
  let backed = 0;
  let total = 0;
  const step = LAYOUT.supportStep;
  for (let k = 0; k < outline.length; k++) {
    const a = outline[k];
    const b = outline[(k + 1) % outline.length];
    const vertical = a[0] === b[0];
    const at = vertical ? a[0] : a[1];
    const [lo, hi] = vertical
      ? [Math.min(a[1], b[1]), Math.max(a[1], b[1])]
      : [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    const n = Math.max(1, Math.round((hi - lo) / step));
    const hit = new Uint8Array(n);
    for (const [u, v] of points) {
      const across = vertical ? u : v;
      const along = vertical ? v : u;
      if (Math.abs(across - at) > 0.06 || along < lo || along > hi) continue;
      hit[Math.min(n - 1, Math.floor(((along - lo) / (hi - lo)) * n))] = 1;
    }
    backed += hit.reduce((x, y) => x + y, 0) * ((hi - lo) / n);
    total += hi - lo;
  }
  return total > 0 ? backed / total : 0;
}

/** Signed area of a polygon (positive: counter-clockwise in x z). */
export function polygonArea(poly: readonly (readonly [number, number])[]): number {
  let area = 0;
  for (let k = 0; k < poly.length; k++) {
    const [x0, z0] = poly[k];
    const [x1, z1] = poly[(k + 1) % poly.length];
    area += x0 * z1 - x1 * z0;
  }
  return area / 2;
}

/** A point of session space in the layout's model frame (meters, floor at 0, longer side along X). */
export function toModel(layout: Pick<RoomLayout, 'angle' | 'center' | 'floorY'>, p: Vec3): Vec3 {
  const [c, s] = [Math.cos(layout.angle), Math.sin(layout.angle)];
  return [c * p[0] + s * p[2] - layout.center[0], p[1] - layout.floorY, -s * p[0] + c * p[2] - layout.center[1]];
}

/** A point of the model frame back in session space: the inverse of `toModel`. */
export function fromModel(layout: Pick<RoomLayout, 'angle' | 'center' | 'floorY'>, p: Vec3): Vec3 {
  const [c, s] = [Math.cos(layout.angle), Math.sin(layout.angle)];
  const [x, z] = [p[0] + layout.center[0], p[2] + layout.center[1]];
  return [c * x - s * z, p[1] + layout.floorY, s * x + c * z];
}

/** A direction of session space in the model frame. */
export function directionToModel(layout: Pick<RoomLayout, 'angle'>, d: Vec3): Vec3 {
  const [c, s] = [Math.cos(layout.angle), Math.sin(layout.angle)];
  return [c * d[0] + s * d[2], d[1], -s * d[0] + c * d[2]];
}

/** Finds the room's layout from its points and its cameras' centers (session space). */
export function findLayout(cloud: RoomCloud, cameras: readonly Vec3[], tapeHeightM: number | null = null): RoomLayout {
  const cameraYs = cameras.map((c) => c[1]);
  const floorY = findFloor(cloud, cameraYs);
  const found = findCeiling(cloud, cameraYs, floorY);
  const heightTaped = tapeHeightM != null && tapeHeightM > 0;
  const ceilingY = heightTaped ? floorY + tapeHeightM : found.y;
  const height = ceilingY - floorY;

  // Wall points: between knee height and just below the ceiling, not facing up or down…
  const { points: p, normals: n, origins: o } = cloud;
  const wall = { x: [] as number[], z: [] as number[], y: [] as number[], nx: [] as number[], nz: [] as number[] };
  const flat: number[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const y = p[i + 1] - floorY;
    // Floor hits from AR tracking (with a normal): triangulated floor points only cover what the
    // photos happened to look at, so their edge says nothing about the walls.
    if (Math.abs(y) < LAYOUT.band && n[i + 1] > 0.85) flat.push(p[i], p[i + 2]);
    if (y < LAYOUT.wallBandLow || y > height - LAYOUT.wallBandTopMargin) continue;
    if (Math.abs(n[i + 1]) > 0.5) continue;
    wall.x.push(p[i]);
    wall.z.push(p[i + 2]);
    wall.y.push(y);
    wall.nx.push(n[i]);
    wall.nz.push(n[i + 2]);
  }
  let angle = wallAngle(wall.x, wall.z);
  const turn = (a: number) => {
    const [c, s] = [Math.cos(a), Math.sin(a)];
    return (x: number, z: number): [number, number] => [c * x + s * z, -s * x + c * z];
  };
  let rot = turn(angle);

  // Candidate planes across each axis, from the points whose normal (if known) faces that axis.
  const axisPoints = (axis: 0 | 1): AxisPoints => {
    const a: number[] = [];
    const b: number[] = [];
    const ys: number[] = [];
    for (let k = 0; k < wall.x.length; k++) {
      const [u, v] = rot(wall.x[k], wall.z[k]);
      if (wall.nx[k] !== 0 || wall.nz[k] !== 0) {
        const [nu, nv] = rot(wall.nx[k], wall.nz[k]);
        if (Math.abs(axis === 0 ? nu : nv) < 0.7) continue;
      }
      a.push(axis === 0 ? u : v);
      b.push(axis === 0 ? v : u);
      ys.push(wall.y[k]);
    }
    return { a: Float64Array.from(a), b: Float64Array.from(b), y: Float64Array.from(ys) };
  };
  // The outline the current points give, and how well walls back it.
  const attempt = () => {
    const us = wallLines(axisPoints(0), height);
    const vs = wallLines(axisPoints(1), height);
    if (us.length < 2 || vs.length < 2) return null;
    // Rays from each point's camera, the cameras, and the floor seen, all turned.
    const rays = new Float64Array((p.length / 3) * 4);
    const floor: number[] = [];
    for (let i = 0, k = 0; i < p.length; i += 3, k += 4) {
      const [a, b] = rot(o[i], o[i + 2]);
      const [c, d] = rot(p[i], p[i + 2]);
      rays.set([a, b, c, d], k);
      if (Math.abs(p[i + 1] - floorY) < LAYOUT.band && n[i + 1] > 0.85) floor.push(c, d);
    }
    const camerasUv = Float64Array.from(cameras.flatMap((c) => rot(c[0], c[2])));
    const inside = roomCells({ us, vs, rays, cameras: camerasUv, floor: Float64Array.from(floor) });
    const outline = traceOutline(
      inside,
      us.map((l) => l.at),
      vs.map((l) => l.at),
    );
    if (outline.length < 4 || polygonArea(outline) < LAYOUT.minArea) return null;
    const turned = wall.x.map((x, k) => rot(x, wall.z[k]));
    return { outline, angle, rot, support: outlineSupport(outline, turned) };
  };
  let best = attempt();
  let fromFloor = false;
  if (!best || best.support < LAYOUT.minSupport) {
    // Plain walls give few points: the edge of the floor AR tracking found runs along their feet.
    // It counts as half way up, so alone it is not a tall wall.
    const edge = flatBoundary(flat);
    if (edge.length) {
      for (const [x, z] of edge) {
        wall.x.push(x);
        wall.z.push(z);
        wall.y.push(height / 2);
        wall.nx.push(0);
        wall.nz.push(0);
      }
      angle = wallAngle(wall.x, wall.z);
      rot = turn(angle);
      const withFloor = attempt();
      // Compared on the same points: both outlines against the walls' and the floor edge's.
      const before = best
        ? outlineSupport(
            best.outline,
            wall.x.map((x, k) => best!.rot(x, wall.z[k])),
          )
        : -1;
      if (withFloor && withFloor.support > before) {
        best = withFloor;
        fromFloor = true;
      }
    }
  }
  if (!best) throw new RoomLayoutError('wallsNotFound');
  angle = best.angle;
  rot = best.rot;
  let outline = best.outline;

  // The longer side along X: a quarter turn more when the room is deeper than wide.
  const extent = (k: 0 | 1) => Math.max(...outline.map((q) => q[k])) - Math.min(...outline.map((q) => q[k]));
  if (extent(1) > extent(0)) {
    angle += Math.PI / 2;
    rot = turn(angle);
    outline = outline.map(([u, v]) => [v, -u]);
  }
  const mid = (k: 0 | 1) => (Math.max(...outline.map((q) => q[k])) + Math.min(...outline.map((q) => q[k]))) / 2;
  const center: [number, number] = [mid(0), mid(1)];
  return {
    wallsFromFloor: fromFloor,
    wallSupport: Math.round(best.support * 100) / 100,
    floorY,
    ceilingY,
    ceilingSeen: found.seen,
    heightTaped,
    angle,
    center,
    outline: outline.map(([u, v]) => [u - center[0], v - center[1]]),
  };
}

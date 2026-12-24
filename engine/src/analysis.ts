import type { CameraPose } from './colmap';
import {
  median,
  mulMat,
  mulMatVec,
  normalize,
  quantileSorted,
  rotationBetween,
  rotY,
  scale,
  symmetricEigen,
  type Mat3,
  type Vec3,
} from './math';
import type { ModelBox, ModelResult, WarningCode } from '../../src/model-format';
import { findRoomPlanes, wallDirection, type PlaneFit } from '../../src/room-planes';
import { dimension, scaleFromReference, solveScale, type ScaleSample, type TapeMeasure } from '../../src/scale';

/**
 * Turns a reconstruction (arbitrary scale and orientation) into a room in meters: finds which
 * way is up, lines the walls up with the axes, puts the floor at y = 0, sets the scale from the
 * tape measurements and finds large objects as boxes. Pure: points and camera poses in,
 * numbers out, so every rule is covered by unit tests with synthetic rooms.
 */

/**
 * Robust extremes where no wall plane is found: ignore the outermost 2 % of points (noise seen
 * through doors and windows).
 */
const LOW = 0.02;
const HIGH = 0.98;
/** Points used for the orientation search; more adds time, not accuracy. */
const SEARCH_POINTS = 20_000;

// Scale and dimension rules are shared with processing on the phone.
export { dimension, solveScale, type ScaleSample, type TapeMeasure } from '../../src/scale';

export interface AnalysisInput {
  /** Dense points, x y z interleaved, in reconstruction units. */
  points: Float32Array;
  cameras: readonly CameraPose[];
  kind: string;
  measures: readonly TapeMeasure[];
  /**
   * Meters per unit from a reference the capture knew (AR tracking of a room walked round): used
   * as the scale, with the tape values only checking it (`scaleFromReference`).
   */
  reference?: { key: string; factor: number } | null;
}

export interface Analysis {
  /** Column-major 4×4 matrix (glTF order) from reconstruction to room coordinates. */
  matrix: number[];
  scale: ModelResult['scale'];
  dimensions: ModelResult['dimensions'];
  outline: ModelResult['outline'];
  objects: ModelBox[];
  warnings: WarningCode[];
  /**
   * Rooms: how many of the six planes (walls, floor, ceiling) were found and how tightly their
   * points hug them (root mean square, cm), once the scale is known. For the log and the benchmark.
   */
  planeFit?: { planes: number; rmsCm: number } | null;
}

/**
 * Which way is up, from the cameras. People hold the phone upright, so each photo's "right"
 * axis is level: up is the direction most perpendicular to all of them (smallest eigenvector of
 * Σ r·rᵀ), signed to agree with the photos' "up" (−down). When all photos face nearly the same
 * way (a facade), the right axes do not span a plane and the average "up" is used instead.
 */
export function estimateUp(cameras: readonly CameraPose[]): Vec3 {
  if (!cameras.length) throw new Error('No cameras to estimate the vertical from');
  const m: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let meanUp: Vec3 = [0, 0, 0];
  for (const cam of cameras) {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i][j] += cam.right[i] * cam.right[j];
    meanUp = [meanUp[0] - cam.down[0], meanUp[1] - cam.down[1], meanUp[2] - cam.down[2]];
  }
  const { values, vectors } = symmetricEigen(m);
  const spread = values[1] / Math.max(values[2], 1e-12);
  if (spread < 0.05) return normalize(meanUp);
  const up = vectors[0];
  return up[0] * meanUp[0] + up[1] * meanUp[1] + up[2] * meanUp[2] >= 0 ? up : scale(up, -1);
}

function sortedColumn(points: Float32Array, axis: number, step = 1): Float64Array {
  const out = new Float64Array(Math.ceil(points.length / 3 / step));
  for (let i = 0, k = 0; i < points.length; i += 3 * step, k++) out[k] = points[i + axis];
  return out.sort();
}

/** Rotates every point by `r`. */
export function rotatePoints(points: Float32Array, r: Mat3): Float32Array {
  const out = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 3) {
    const p = mulMatVec(r, [points[i], points[i + 1], points[i + 2]]);
    out[i] = p[0];
    out[i + 1] = p[1];
    out[i + 2] = p[2];
  }
  return out;
}

/**
 * The turn around Y (radians, 0 to π/2) that lines the walls up with X and Z: the one whose
 * robust bounding rectangle of the floor plan is smallest. Points must already be upright.
 */
export function wallAngle(points: Float32Array): number {
  const step = Math.max(1, Math.floor(points.length / 3 / SEARCH_POINTS));
  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < points.length; i += 3 * step) {
    xs.push(points[i]);
    zs.push(points[i + 2]);
  }
  const area = (rad: number) => {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const u = new Float64Array(xs.length);
    const v = new Float64Array(xs.length);
    for (let i = 0; i < xs.length; i++) {
      u[i] = c * xs[i] + s * zs[i];
      v[i] = -s * xs[i] + c * zs[i];
    }
    u.sort();
    v.sort();
    return (quantileSorted(u, HIGH) - quantileSorted(u, LOW)) * (quantileSorted(v, HIGH) - quantileSorted(v, LOW));
  };
  const deg = Math.PI / 180;
  let best = 0;
  let bestArea = Infinity;
  for (let a = 0; a < 90; a++) {
    const value = area(a * deg);
    if (value < bestArea) [best, bestArea] = [a * deg, value];
  }
  const coarse = best;
  for (let a = -1; a <= 1; a += 0.1) {
    const value = area(coarse + a * deg);
    if (value < bestArea) [best, bestArea] = [coarse + a * deg, value];
  }
  return ((best % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
}

/** A tape value and the reconstruction length it corresponds to, for one scale estimate. */

/** Room extents in reconstruction units, after alignment (X is the long side). */
interface Extents {
  long: number;
  short: number;
  height: number;
}

/**
 * Pairs each tape value with the matching length of the reconstruction, by kind of space.
 * Length and width are matched by size (the longer tape value goes with the longer side), so it
 * does not matter which wall the user called "length".
 */
export function scaleSamples(kind: string, measures: readonly TapeMeasure[], ext: Extents): ScaleSample[] {
  const value = (key: string) => {
    const v = measures.find((m) => m.key === key)?.valueCm;
    return v != null && v > 0 ? v / 100 : null;
  };
  const samples: ScaleSample[] = [];
  if (kind === 'room' || kind === 'outdoor') {
    const sides = [
      { key: 'length', m: value('length') },
      { key: 'width', m: value('width') },
    ];
    const known = sides.filter((s): s is { key: string; m: number } => s.m != null);
    if (known.length === 2) {
      known.sort((a, b) => b.m - a.m);
      samples.push({ key: known[0].key, meters: known[0].m, modelUnits: ext.long });
      samples.push({ key: known[1].key, meters: known[1].m, modelUnits: ext.short });
    } else if (known.length === 1) {
      // One side only: which wall it is cannot be told apart in a squarish room, so it is used
      // only when the room is clearly longer than wide: "length" is then the long side.
      if (ext.long / ext.short > 1.3) {
        const side = known[0].key === 'length' ? ext.long : ext.short;
        samples.push({ key: known[0].key, meters: known[0].m, modelUnits: side });
      }
    }
    const diagonal = value('diagonal');
    if (diagonal != null)
      samples.push({ key: 'diagonal', meters: diagonal, modelUnits: Math.hypot(ext.long, ext.short) });
    const height = kind === 'room' ? value('height') : null;
    if (height != null) samples.push({ key: 'height', meters: height, modelUnits: ext.height });
  } else if (kind === 'facade') {
    const width = value('facadeWidth');
    if (width != null) samples.push({ key: 'facadeWidth', meters: width, modelUnits: ext.long });
  }
  return samples.filter((s) => s.modelUnits > 0);
}

/**
 * Column-major 4×4 matrix (glTF order) of p' = k · (R · p − center): rotate the reconstruction
 * into place, move `center` (in rotated units) to the origin, and scale to meters.
 */
export function placementMatrix(r: Mat3, center: Vec3, k: number): number[] {
  const t = scale(center, -k);
  return [
    r[0][0] * k,
    r[1][0] * k,
    r[2][0] * k,
    0,
    r[0][1] * k,
    r[1][1] * k,
    r[2][1] * k,
    0,
    r[0][2] * k,
    r[1][2] * k,
    r[2][2] * k,
    0,
    t[0],
    t[1],
    t[2],
    1,
  ];
}

export function analyze(input: AnalysisInput): Analysis {
  if (input.points.length < 30) throw new Error('Too few points to measure the space');
  const up = estimateUp(input.cameras);
  const upright = rotationBetween(up, [0, 1, 0]);
  const p1 = rotatePoints(input.points, upright);
  // A room's walls are found by their peaks, which stray points do not move (`room-planes.ts`).
  let yaw = input.kind === 'room' ? wallDirection(p1) : wallAngle(p1);
  let p2 = rotatePoints(p1, rotY(yaw));

  const step = Math.max(1, Math.floor(p2.length / 3 / 200_000));
  let xs = sortedColumn(p2, 0, step);
  let zs = sortedColumn(p2, 2, step);
  // A room is measured between its walls, floor and ceiling (`room-planes.ts`); a side where no plane
  // stands out, and other kinds of space, fall back to the spread of the points.
  let planes = input.kind === 'room' ? findRoomPlanes(p2, step) : null;
  const along = (low: PlaneFit | null | undefined, high: PlaneFit | null | undefined, sorted: Float64Array) =>
    (high?.position ?? quantileSorted(sorted, HIGH)) - (low?.position ?? quantileSorted(sorted, LOW));
  if (along(planes?.z.low, planes?.z.high, zs) > along(planes?.x.low, planes?.x.high, xs)) {
    // Make X the long side.
    yaw += Math.PI / 2;
    p2 = rotatePoints(p1, rotY(yaw));
    xs = sortedColumn(p2, 0, step);
    zs = sortedColumn(p2, 2, step);
    planes = planes && findRoomPlanes(p2, step);
  }
  const ys = sortedColumn(p2, 1, step);
  const x0 = planes?.x.low?.position ?? quantileSorted(xs, LOW);
  const x1 = planes?.x.high?.position ?? quantileSorted(xs, HIGH);
  const z0 = planes?.z.low?.position ?? quantileSorted(zs, LOW);
  const z1 = planes?.z.high?.position ?? quantileSorted(zs, HIGH);
  const floorY = planes?.floor?.position ?? quantileSorted(ys, 0.01);
  const ceilingY = planes?.ceiling?.position ?? quantileSorted(ys, 0.99);
  const ext: Extents = { long: x1 - x0, short: z1 - z0, height: ceilingY - floorY };
  const center: Vec3 = [(x0 + x1) / 2, floorY, (z0 + z1) / 2];

  const warnings: WarningCode[] = [];
  const walls = planes ? [planes.x.low, planes.x.high, planes.z.low, planes.z.high] : [];
  if (walls.some((w) => !w)) warnings.push('wallsNotFound');
  const samples = scaleSamples(input.kind, input.measures, ext);
  const scaleInfo = input.reference ? scaleFromReference(input.reference, samples) : solveScale(samples);
  if (scaleInfo.factor == null) {
    warnings.push(input.kind === 'stairs' ? 'noScaleRule' : 'noScale');
  } else if ((scaleInfo.spread ?? 0) > 0.1) {
    warnings.push('scaleDisagrees');
  }
  const f = scaleInfo.factor;
  const k = f ?? 1;

  const matrix = placementMatrix(mulMat(rotY(yaw), upright), center, k);

  const tape = (key: string) => input.measures.find((m) => m.key === key)?.valueCm ?? null;
  const longTape = (() => {
    const l = tape('length');
    const w = tape('width');
    if (l != null && w != null) return [Math.max(l, w), Math.min(l, w)];
    return [l, w];
  })();
  const isRoomLike = input.kind === 'room' || input.kind === 'outdoor';
  const dimensions: ModelResult['dimensions'] = {
    length: dimension(input.kind === 'facade' ? tape('facadeWidth') : longTape[0], ext.long, f),
    width: dimension(input.kind === 'facade' ? null : longTape[1], ext.short, f),
    height: input.kind === 'room' ? dimension(tape('height'), ext.height, f) : { valueCm: null, status: 'PENDING' },
  };

  const outline: [number, number][] =
    f != null && isRoomLike
      ? [
          [-(ext.long * f) / 2, -(ext.short * f) / 2],
          [(ext.long * f) / 2, -(ext.short * f) / 2],
          [(ext.long * f) / 2, (ext.short * f) / 2],
          [-(ext.long * f) / 2, (ext.short * f) / 2],
        ]
      : [];

  let objects: ModelBox[] = [];
  if (f != null && input.kind === 'room') {
    const metric = new Float32Array(p2.length);
    for (let i = 0; i < p2.length; i += 3) {
      metric[i] = (p2[i] - center[0]) * f;
      metric[i + 1] = (p2[i + 1] - center[1]) * f;
      metric[i + 2] = (p2[i + 2] - center[2]) * f;
    }
    objects = detectObjects(metric, (ext.long * f) / 2, (ext.short * f) / 2, ext.height * f);
    if (!objects.length) warnings.push('noObjects');
  }

  const fits = planes ? [...walls, planes.floor, planes.ceiling].filter((p): p is PlaneFit => !!p) : [];
  const planeFit =
    planes && f != null && fits.length
      ? { planes: fits.length, rmsCm: Math.sqrt(fits.reduce((a, p) => a + p.rms ** 2, 0) / fits.length) * f * 100 }
      : null;
  return { matrix, scale: scaleInfo, dimensions, outline, objects, warnings, planeFit };
}

/** Grid cell for object detection, meters. */
const CELL = 0.05;
/** Gap to a wall under which a box is always stretched to touch it (reconstruction noise). */
const SNAP = 0.1;
/**
 * Deepest furniture that stands against a wall (a sofa): a wider gap to the wall is stretched
 * only when the floor in it was never seen, because the object hides it.
 */
const MAX_DEPTH = 1.0;
/** Share of a strip's floor cells that must show floor points for the floor to count as seen. */
const FLOOR_SEEN = 0.3;
/** Points this close to y = 0 belong to the floor. */
const FLOOR_BAND = 0.08;
/** Smallest footprint (m²) and height (m) of a detected object. */
const MIN_AREA = 0.08;
const MIN_HEIGHT = 0.3;

/**
 * Large objects as boxes, from points in room coordinates (meters, floor at 0, centered).
 * Points standing above the floor and away from the walls are binned on a 5 cm floor grid;
 * connected areas big and tall enough become boxes. Furniture against a wall is often seen only
 * from the front (a wardrobe shows its doors, not its depth), so a box is stretched to a wall
 * when the gap is small or when the floor in the gap was never seen. Every size is ESTIMATED.
 */
export function detectObjects(points: Float32Array, halfX: number, halfZ: number, height: number): ModelBox[] {
  const margin = 0.08;
  const top = height * 0.9; // below the ceiling, so it does not join everything into one blob
  const nx = Math.max(1, Math.ceil((2 * halfX) / CELL));
  const nz = Math.max(1, Math.ceil((2 * halfZ) / CELL));
  const counts = new Uint32Array(nx * nz);
  const cellOf = (x: number, z: number) => {
    if (Math.abs(x) > halfX - margin || Math.abs(z) > halfZ - margin) return -1;
    const i = Math.min(nx - 1, Math.floor((x + halfX) / CELL));
    const j = Math.min(nz - 1, Math.floor((z + halfZ) / CELL));
    return j * nx + i;
  };
  const floor = new Uint32Array(nx * nz);
  const anyCell = (x: number, z: number) =>
    Math.min(nz - 1, Math.max(0, Math.floor((z + halfZ) / CELL))) * nx +
    Math.min(nx - 1, Math.max(0, Math.floor((x + halfX) / CELL)));
  for (let p = 0; p < points.length; p += 3) {
    const y = points[p + 1];
    if (Math.abs(y) < FLOOR_BAND) floor[anyCell(points[p], points[p + 2])]++;
    if (y < 0.1 || y > top) continue;
    const c = cellOf(points[p], points[p + 2]);
    if (c >= 0) counts[c]++;
  }
  /** Whether the floor was seen in the rectangle [x0, x1] × [z0, z1]. */
  const floorSeen = (x0: number, x1: number, z0: number, z1: number) => {
    // At least one sample across, even for a strip thinner than a cell.
    const ni = Math.max(1, Math.round((x1 - x0) / CELL));
    const nj = Math.max(1, Math.round((z1 - z0) / CELL));
    let seen = 0;
    for (let j = 0; j < nj; j++) {
      for (let i = 0; i < ni; i++) {
        if (floor[anyCell(x0 + ((i + 0.5) * (x1 - x0)) / ni, z0 + ((j + 0.5) * (z1 - z0)) / nj)] > 0) seen++;
      }
    }
    return seen / (ni * nj) >= FLOOR_SEEN;
  };
  /** Stretch to a wall `gap` away, with the strip between them given as a rectangle. */
  const reachesWall = (gap: number, x0: number, x1: number, z0: number, z1: number) =>
    gap < SNAP || (gap < MAX_DEPTH && !floorSeen(x0, x1, z0, z1));
  const nonzero = [...counts].filter((n) => n > 0);
  if (!nonzero.length) return [];
  const threshold = Math.max(2, median(nonzero) * 0.5);
  let occupied: Uint8Array = Uint8Array.from(counts, (n) => (n >= threshold ? 1 : 0));
  occupied = morph(morph(occupied, nx, nz, true), nx, nz, false); // closing joins small gaps

  const { label, comps } = labelComponents(occupied, nx, nz);

  // Sizes from the points themselves, not the grid cells (cells would add up to 5 cm a side):
  // the 1st–99th percentiles across, and the 97th percentile of the height, so stray points do
  // not count.
  const spans = comps.map(() => ({ xs: [] as number[], ys: [] as number[], zs: [] as number[] }));
  for (let p = 0; p < points.length; p += 3) {
    const y = points[p + 1];
    if (y < 0.1 || y > top) continue;
    const c = cellOf(points[p], points[p + 2]);
    if (c < 0 || label[c] < 0) continue;
    const span = spans[label[c]];
    span.xs.push(points[p]);
    span.ys.push(y);
    span.zs.push(points[p + 2]);
  }

  const roomArea = 4 * halfX * halfZ;
  const found: { box: ModelBox; area: number }[] = [];
  comps.forEach((_, index) => {
    const { xs, ys, zs } = spans[index];
    if (xs.length < 10) return;
    const sorted = (v: number[]) => v.sort((a, b) => a - b);
    const h = quantileSorted(sorted(ys), 0.97);
    if (h < MIN_HEIGHT) return;
    sorted(xs);
    sorted(zs);
    const [x0, x1] = [quantileSorted(xs, 0.01), quantileSorted(xs, 0.99)];
    const [z0, z1] = [quantileSorted(zs, 0.01), quantileSorted(zs, 0.99)];
    // Strips run from the box to just short of the wall, where wall points blur the floor.
    const w = SNAP;
    const minX = reachesWall(x0 + halfX, -halfX + w, x0, z0, z1) ? -halfX : x0;
    const maxX = reachesWall(halfX - x1, x1, halfX - w, z0, z1) ? halfX : x1;
    const minZ = reachesWall(z0 + halfZ, x0, x1, -halfZ + w, z0) ? -halfZ : z0;
    const maxZ = reachesWall(halfZ - z1, x0, x1, z1, halfZ - w) ? halfZ : z1;
    const area = (maxX - minX) * (maxZ - minZ);
    if (area < MIN_AREA) return;
    if (area > roomArea * 0.5) return; // a merged blob, not an object
    const round = (v: number) => Math.round(v * 100) / 100;
    found.push({
      area,
      box: {
        id: '',
        label: '',
        x: round((minX + maxX) / 2),
        z: round((minZ + maxZ) / 2),
        sx: round(maxX - minX),
        sy: round(h),
        sz: round(maxZ - minZ),
        yawDeg: 0,
        status: 'ESTIMATED',
        source: 'detected',
      },
    });
  });
  return found
    .sort((a, b) => b.area - a.area)
    .slice(0, 20)
    .map(({ box }, i) => ({ ...box, id: `obj-${i + 1}` }));
}

/**
 * Connected areas of a grid's occupied cells (8-neighborhood): each cell's area index (−1 when
 * empty) and each area's cells.
 */
export function labelComponents(occupied: Uint8Array, nx: number, nz: number) {
  const label = new Int32Array(nx * nz).fill(-1);
  const comps: { cells: number[] }[] = [];
  for (let start = 0; start < occupied.length; start++) {
    if (!occupied[start] || label[start] >= 0) continue;
    const cells: number[] = [];
    const queue = [start];
    label[start] = comps.length;
    while (queue.length) {
      const c = queue.pop()!;
      cells.push(c);
      const ci = c % nx;
      const cj = Math.floor(c / nx);
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const i = ci + di;
          const j = cj + dj;
          if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
          const n = j * nx + i;
          if (occupied[n] && label[n] < 0) {
            label[n] = comps.length;
            queue.push(n);
          }
        }
      }
    }
    comps.push({ cells });
  }
  return { label, comps };
}

/** One step of binary dilation (`grow`) or erosion on a grid, 8-neighborhood. */
function morph(grid: Uint8Array, nx: number, nz: number, grow: boolean): Uint8Array {
  const out = new Uint8Array(grid.length);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      let any = false;
      let all = true;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const a = i + di;
          const b = j + dj;
          const v = a >= 0 && b >= 0 && a < nx && b < nz ? grid[b * nx + a] : 0;
          any ||= v === 1;
          all &&= v === 1;
        }
      }
      out[j * nx + i] = (grow ? any : all) ? 1 : 0;
    }
  }
  return out;
}

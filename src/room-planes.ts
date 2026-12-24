/**
 * Finds a room's walls, floor and ceiling as planes in a cloud whose walls are already lined up
 * with the axes (`analysis.ts` turns it so), and measures between them. Pure.
 *
 * Why planes and not the spread of the points: points seen through a door or a window lie
 * beyond the walls, and furniture or a wall that was barely photographed pulls a spread in. A
 * wall, though, is many points at one distance along its axis: a tall, narrow peak in a
 * histogram of that coordinate. Stray points beyond it are too few to make a peak, and furniture
 * stands inside it. So each side's wall is the outermost strong peak, and its exact place is
 * the median of the points round that peak. How tightly those points hug it (`rms`) says how
 * well the plane holds.
 *
 * The cloud has no scale yet, so every size here is a share of the cloud's own extent.
 */

/** A plane perpendicular to one axis. */
export interface PlaneFit {
  /** Where it crosses its axis, in cloud units. */
  position: number;
  /** Root mean square distance of its points from it, cloud units: how well the plane holds. */
  rms: number;
  /** Share of the points used that lie on it. */
  share: number;
}

/** Histogram bins across the cloud's extent along one axis (a 4 m room: about 2.7 cm each). */
const BINS = 150;
/** A wall's peak must reach this share of the highest peak along that axis. */
const PEAK_SHARE = 0.25;
/** ...and this many times the median bin. */
const PROMINENCE = 4;
/** Fewest points a wall's peak bin must hold. */
const MIN_PEAK_POINTS = 8;
/** Ceilings are often photographed far less than floors: their peak need only reach this share. */
const FLAT_PEAK_SHARE = 0.08;
/** Points within this many bins of the peak belong to the plane. */
const BAND_BINS = 1.5;
/** Floor and ceiling are found from the room without this share of its size next to each wall. */
const INSET = 0.1;
/** The two walls of an axis must be at least this share of the extent apart. */
const MIN_SEPARATION = 0.3;

const quantile = (sorted: ArrayLike<number>, q: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/** The planes at both ends of one axis, from the points' coordinates along it; null where none stands out. */
export function findWalls(
  values: ArrayLike<number>,
  peakShare = PEAK_SHARE,
): { low: PlaneFit | null; high: PlaneFit | null } {
  const none = { low: null, high: null };
  if (values.length < 50) return none;
  const sorted = Float64Array.from(values).sort();
  const lo = quantile(sorted, 0.002);
  const hi = quantile(sorted, 0.998);
  const span = hi - lo;
  if (!(span > 0)) return none;
  const bin = span / BINS;
  const start = lo - 3 * bin;
  const n = BINS + 6;
  const counts = new Float64Array(n);
  for (const v of sorted) {
    const i = Math.floor((v - start) / bin);
    if (i >= 0 && i < n) counts[i]++;
  }
  // Light smoothing, so a wall that falls on a bin edge still makes one peak.
  const h = counts.map((c, i) => (i > 0 && i < n - 1 ? (counts[i - 1] + 2 * c + counts[i + 1]) / 4 : c));
  const top = Math.max(...h);
  // A peak must also stand well above the typical bin, so an even spread (no wall) has none.
  const typical = Float64Array.from(h).sort()[n >> 1];
  const threshold = Math.max(MIN_PEAK_POINTS, peakShare * top, PROMINENCE * typical);
  const peakFrom = (from: number, step: 1 | -1): number | null => {
    for (let i = from; i >= 0 && i < n; i += step) {
      if (h[i] < threshold) continue;
      let j = i;
      while (j + step >= 0 && j + step < n && h[j + step] > h[j]) j += step; // climb to the top
      return j;
    }
    return null;
  };
  const fit = (peak: number | null): PlaneFit | null => {
    if (peak == null) return null;
    const center = start + (peak + 0.5) * bin;
    const near: number[] = [];
    for (const v of sorted) if (Math.abs(v - center) <= BAND_BINS * bin) near.push(v);
    if (near.length < MIN_PEAK_POINTS) return null;
    const position = quantile(near, 0.5);
    const rms = Math.sqrt(near.reduce((a, v) => a + (v - position) ** 2, 0) / near.length);
    return { position, rms, share: near.length / sorted.length };
  };
  const low = fit(peakFrom(0, 1));
  const high = fit(peakFrom(n - 1, -1));
  if (low && high && high.position - low.position < MIN_SEPARATION * span) {
    // One surface only (the other wall was not photographed): keep the side that is farther out.
    return low.position - lo < hi - high.position ? { low, high: null } : { low: null, high };
  }
  return { low, high };
}

export interface RoomPlanes {
  x: { low: PlaneFit | null; high: PlaneFit | null };
  z: { low: PlaneFit | null; high: PlaneFit | null };
  floor: PlaneFit | null;
  ceiling: PlaneFit | null;
}

/**
 * Walls along X and Z, floor and ceiling, from a cloud (x y z interleaved, Y up, walls along the
 * axes). Walls are found from the points between knee and head height, where furniture is
 * thinner and the floor and ceiling do not count; floor and ceiling from the points well inside
 * the walls, so neither the walls nor anything seen through a window counts. Every `step`-th
 * point is used.
 */
export function findRoomPlanes(points: Float32Array, step = 1): RoomPlanes {
  const ys: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3 * step) ys.push(points[i + 1]);
  const sortedY = Float64Array.from(ys).sort();
  const y0 = quantile(sortedY, 0.01);
  const y1 = quantile(sortedY, 0.99);
  const [bandLo, bandHi] = [y0 + 0.3 * (y1 - y0), y0 + 0.85 * (y1 - y0)];
  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3 * step) {
    const y = points[i + 1];
    if (y < bandLo || y > bandHi) continue;
    xs.push(points[i]);
    zs.push(points[i + 2]);
  }
  const x = findWalls(xs);
  const z = findWalls(zs);
  // Floor and ceiling from the middle of the room: away from the walls, whose points would
  // otherwise fill every height evenly and hide a sparsely photographed ceiling.
  const inner = (a: PlaneFit | null, b: PlaneFit | null, values: number[]): [number, number] => {
    const sorted = Float64Array.from(values).sort();
    const lo = a?.position ?? quantile(sorted, 0.02);
    const hi = b?.position ?? quantile(sorted, 0.98);
    const inset = INSET * (hi - lo);
    return [lo + inset, hi - inset];
  };
  const [ix0, ix1] = inner(x.low, x.high, xs);
  const [iz0, iz1] = inner(z.low, z.high, zs);
  const inside: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3 * step) {
    const [px, pz] = [points[i], points[i + 2]];
    if (px >= ix0 && px <= ix1 && pz >= iz0 && pz <= iz1) inside.push(points[i + 1]);
  }
  const y = findWalls(inside, FLAT_PEAK_SHARE);
  return { x, z, floor: y.low, ceiling: y.high };
}

/** Points used for the wall direction search; more adds time, not accuracy. */
const ANGLE_POINTS = 20_000;
/** Histogram bins across the cloud for the wall direction search. */
const ANGLE_BINS = 200;

/**
 * Which way the walls run (radians about Y, in [0, 90°)), from an upright cloud: the turn that
 * makes the walls line up with the axes. Lined up, each wall falls into one or two bins of a
 * histogram along its axis, so the histograms are as peaked as they get (largest sum of squared
 * counts). Unlike the smallest bounding box, this ignores points seen through doors and windows,
 * which are too few and too spread out to make peaks. Uses the points between knee and head
 * height, where walls are and floor and ceiling are not.
 */
export function wallDirection(points: Float32Array): number {
  const ys: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) ys.push(points[i + 1]);
  const sortedY = Float64Array.from(ys).sort();
  const [y0, y1] = [quantile(sortedY, 0.01), quantile(sortedY, 0.99)];
  const [bandLo, bandHi] = [y0 + 0.3 * (y1 - y0), y0 + 0.85 * (y1 - y0)];
  const xs: number[] = [];
  const zs: number[] = [];
  const step = Math.max(1, Math.floor(points.length / 3 / ANGLE_POINTS));
  for (let i = 0; i + 2 < points.length; i += 3 * step) {
    const y = points[i + 1];
    if (y < bandLo || y > bandHi) continue;
    xs.push(points[i]);
    zs.push(points[i + 2]);
  }
  if (xs.length < 50) return 0;
  const cx = quantile(Float64Array.from(xs).sort(), 0.5);
  const cz = quantile(Float64Array.from(zs).sort(), 0.5);
  const radii = Float64Array.from(xs.map((x, i) => Math.hypot(x - cx, zs[i] - cz))).sort();
  const r = quantile(radii, 0.95) || 1;
  const bin = (2 * r) / ANGLE_BINS;
  const u = new Float64Array(ANGLE_BINS);
  const v = new Float64Array(ANGLE_BINS);
  const peakedness = (rad: number) => {
    u.fill(0);
    v.fill(0);
    const [c, s] = [Math.cos(rad), Math.sin(rad)];
    for (let i = 0; i < xs.length; i++) {
      const [dx, dz] = [xs[i] - cx, zs[i] - cz];
      const iu = Math.floor((c * dx + s * dz + r) / bin);
      const iv = Math.floor((-s * dx + c * dz + r) / bin);
      if (iu >= 0 && iu < ANGLE_BINS) u[iu]++;
      if (iv >= 0 && iv < ANGLE_BINS) v[iv]++;
    }
    let sum = 0;
    for (let k = 0; k < ANGLE_BINS; k++) sum += u[k] * u[k] + v[k] * v[k];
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

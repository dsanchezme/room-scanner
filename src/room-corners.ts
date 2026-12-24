import { cameraCenter, worldRay, type ArPlace } from './ar';
import { median } from './depth-probe';
import { creaseFit, FLOOR_LINE, FloorLevel } from './floor-line';
import { selfCrossing, type Vec2 } from './floor-plan';
import type { Vec3 } from './hull';
import { PHOTO_DEPTH, type ValueMap } from './photo-depth';
import { LAYOUT, polygonArea } from './room-layout';
import type { SessionTrace } from './room-trace';
import type { SurfaceHit } from './surface';

/**
 * A walked room's corners found from its photos, with nothing tapped (pure).
 *
 * Why: tracing a room by tapping its corners is slow, and on the first real room ARCore found no
 * plain wall, so the walls came from the edge of the floor and followed the furniture
 * (`docs/room-phone-field-test.md`). Two things do hold on such a phone: ARCore's floor is in
 * meters, and the depth model (`depth-worker.ts`), which cannot say how far anything is, does see
 * where the floor turns up into a wall and where a wall turns into the ceiling. The wall test on
 * the Galaxy A22 4G put the wall's foot found this way within −6 to +7 cm of a tape
 * (`floor-line.ts`, roadmap).
 *
 * So, for a chosen set of the walk's photos (`pickPhotos`):
 *
 * 1. Down each of a few dozen columns of the picture, the crease between the floor and the wall
 *    and the one between the wall and the ceiling (`photoCreases`).
 * 2. The ceiling's height, when no tape gives it: in a column with both creases, the floor
 *    crease says how far the wall is and the ceiling crease how high it reaches
 *    (`ceilingFromCreases`), the middle value over the walk; failing that, the height at which
 *    the ceiling creases fall on the walls found from the floor's (`ceilingByAlignment`).
 * 3. Each crease cast onto its plane (the floor, or the ceiling) is a point of a wall's foot or
 *    top seen from above, with the camera that saw it (`creaseSamples`). Hits that ARCore found
 *    on upright surfaces count too.
 * 4. Walls are straight lines most of those points lie on, seen from the room's side, found one
 *    after another (`findWallLines`, RANSAC), then squared to the room's main direction when
 *    they are nearly square to it.
 * 5. Seen from the middle of the walk, every direction meets one wall: the nearest one seen there
 *    among the walls whose top was seen (furniture hides a wall's foot but rarely its top, and the
 *    next room's walls seen through a door lie farther), or one reached past what was seen of it
 *    when none was. Going round, each change of wall is a corner where the two walls meet, even
 *    when a wardrobe hides it (`outlineFromWalls`).
 *
 * The corners are estimates, like tapped ones; the viewer asks to check the plan
 * (`cornersFound`). Limits: a room that cannot all be seen from one point (a deep L) can lose a
 * part; a wall seen nowhere is bridged by its neighbors.
 */

export const CORNERS = {
  /** Photos given to the depth model at most (seconds each on a mid-range phone). */
  maxPhotos: 48,
  /** Photos are spread round the walk by heading, in bins of this many degrees… */
  headingBinDeg: 15,
  /**
   * …two per bin: the one tilted closest to each of these (degrees, down is negative), a little
   * down for the walls' foot and a little up for their top.
   */
  preferPitchDeg: [-15, 10],
  /** …among those tilted within these (looking at the floor or straight up shows no wall). */
  minPitchDeg: -55,
  maxPitchDeg: 35,
  /** Columns of each picture searched for creases, across this part of its width. */
  columns: 25,
  fromX: 0.06,
  toX: 0.94,
  /** The floor's crease is looked for this far below the ceiling's (share of the picture). */
  creaseGap: 0.05,
  /** A crease cast onto its plane farther than this from the camera is not trusted (meters). */
  maxReachM: 8,
  /** A crease whose run changes slower than this share of its photo's floor (or ceiling) is on something else. */
  minRateShare: 0.7,
  /** The ceiling from creases needs this many columns with both, and lies within these heights. */
  minCeilingColumns: 8,
  minCeilingM: 1.9,
  maxCeilingM: 5,
  /** Heights tried apart when the ceiling is found from where its creases fall (meters). */
  ceilingStepM: 0.02,
  /** Upright AR hits lower than this above the floor are clutter (meters). */
  minHitHeightM: 0.3,
  /** A point this close to a wall's line (meters)… */
  inlierM: 0.05,
  /** Lines tried for each wall. */
  tries: 400,
  /** Two points closer than this give too loose a line to try (meters). */
  minPairM: 0.3,
  /** A wall needs this many points, from this many photos. */
  minPoints: 10,
  minShots: 2,
  /** Walls looked for at most. */
  maxWalls: 20,
  /** Walls within this of square to the room's main direction are squared to it (degrees). */
  squareDeg: 8,
  /** A wall still stands this far past what was seen of it (meters): furniture hides its ends. */
  reachM: 1.2,
  /** A wall with this many points of its top is a wall, not furniture. */
  minTopPoints: 5,
  /** Directions tried round the middle (degrees apart), and runs narrower than this are dropped. */
  sweepStepDeg: 1,
  minRunDeg: 4,
  /** Two walls closer than this to parallel meet in a step, not a corner (degrees). */
  minCornerAngleDeg: 25,
  /** Corners farther than this from the middle are not a room (meters). */
  maxRangeM: 12,
};

type Config = typeof CORNERS;

/** Where a picture's creases are, down one column (shares of its width and height). */
export interface ColumnCreases {
  x: number;
  floor: number | null;
  ceiling: number | null;
  /** How fast the model's value changes over the floor below the crease, and over the ceiling above its own. */
  floorSlope: number;
  ceilingSlope: number;
  /** Whether each crease's two runs meet (see `CreaseFit.joined`): a jump is one thing in front of another. */
  floorJoined: boolean;
  ceilingJoined: boolean;
}

/** The creases of one photo of the walk. */
export interface PhotoCreases {
  /** Index of the photo in the walk. */
  shot: number;
  place: ArPlace;
  columns: ColumnCreases[];
}

/** A point of a wall seen from above: where (x z), the camera that saw it, and how. */
export interface WallSample {
  p: Vec2;
  from: Vec2;
  shot: number;
  /** The wall's foot (floor crease), its top (ceiling crease) or an AR hit on it. */
  kind: 'foot' | 'top' | 'hit';
}

/** A wall found from the samples: a line on the floor, seen from above. */
export interface WallLine {
  /** The middle of its points and its unit direction. */
  at: Vec2;
  dir: Vec2;
  /** The unit normal facing the side it was seen from (into the room). */
  normal: Vec2;
  /** What was seen of it, along `dir` from `at` (meters). */
  from: number;
  to: number;
  points: number;
  /** Points of its top (ceiling creases): furniture rarely has any. */
  tops: number;
}

/** The room found: its corners on the floor (x z, counter-clockwise) and its walls. */
export interface FoundRoom {
  corners: Vec2[];
  walls: WallLine[];
  /** Share of the outline's length that was seen, not bridged (0–1). */
  seenShare: number;
}

const DEG = Math.PI / 180;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];

/** How the camera is turned: heading round the vertical and tilt (degrees, down negative). */
function cameraAim(place: ArPlace): { headingDeg: number; pitchDeg: number } {
  const m = place.view;
  // The camera looks along its −Z axis.
  const f: Vec3 = [-m[8], -m[9], -m[10]];
  return {
    headingDeg: (((Math.atan2(f[0], -f[2]) / DEG) % 360) + 360) % 360,
    pitchDeg: Math.asin(Math.max(-1, Math.min(1, f[1]))) / DEG,
  };
}

/**
 * The photos to give the depth model: spread round the walk by where they look (one per heading
 * bin), the ones tilted closest to a little down and a little up, so the walls' foot and top show.
 */
export function pickPhotos(places: readonly (ArPlace | null)[], cfg: Config = CORNERS): number[] {
  const best = new Map<string, { shot: number; score: number }>();
  places.forEach((place, shot) => {
    if (!place) return;
    const { headingDeg, pitchDeg } = cameraAim(place);
    if (pitchDeg < cfg.minPitchDeg || pitchDeg > cfg.maxPitchDeg) return;
    const bin = Math.floor(headingDeg / cfg.headingBinDeg);
    cfg.preferPitchDeg.forEach((prefer, k) => {
      const score = Math.abs(pitchDeg - prefer);
      const key = `${bin}:${k}`;
      const held = best.get(key);
      if (!held || score < held.score) best.set(key, { shot, score });
    });
  });
  const chosen = [...best.values()].sort((a, b) => a.score - b.score);
  const shots = [...new Set(chosen.map((c) => c.shot))].slice(0, cfg.maxPhotos);
  return shots.sort((a, b) => a - b);
}

/** The map turned upside down, so the ceiling's crease looks like the floor's. */
function flipped(map: ValueMap): ValueMap {
  const { width, height, data } = map;
  const out = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) out[(height - 1 - j) * width + i] = data[j * width + i];
  }
  return { data: out, width, height };
}

/**
 * The creases down the picture's columns: first between the wall and the ceiling (the floor's
 * search turned upside down), then between the floor and the wall, looked for below it so the
 * two are not taken for each other.
 */
export function photoCreases(map: ValueMap, place: ArPlace, shot: number, cfg: Config = CORNERS): PhotoCreases {
  const upside = flipped(map);
  const columns: ColumnCreases[] = [];
  for (let c = 0; c < cfg.columns; c++) {
    const x = cfg.fromX + ((cfg.toX - cfg.fromX) * c) / (cfg.columns - 1);
    const up = creaseFit(upside, x);
    const ceiling = up === null ? null : 1 - up.y;
    const fromY = Math.min(0.7, Math.max(FLOOR_LINE.fromY, ceiling === null ? 0 : ceiling + cfg.creaseGap));
    const down = creaseFit(map, x, { ...FLOOR_LINE, fromY } as typeof FLOOR_LINE);
    columns.push({
      x,
      floor: down?.y ?? null,
      ceiling,
      floorSlope: down?.slope ?? 0,
      ceilingSlope: up?.slope ?? 0,
      floorJoined: down?.joined ?? false,
      ceilingJoined: up?.joined ?? false,
    });
  }
  return { shot, place, columns };
}

/**
 * The creases of a photo that lie on the floor and the ceiling themselves. Over a level plane the
 * model's value changes at the same rate down every column of a picture, faster the farther the
 * plane is from the camera's height; a sofa's seat meeting the wall behind it, or a wardrobe's top
 * under the wall above it, makes a crease of the same shape over a nearer, flatter run. Cast onto
 * the floor or the ceiling such a crease lands well past the wall, so creases whose run is much
 * flatter than the photo's floor (or ceiling) are dropped, and so are creases whose two runs do
 * not meet (a wardrobe's top against the wall behind it). The photo's rate is the upper quarter
 * of its columns' rates: most columns see the floor itself.
 */
export function trustedCreases(photo: PhotoCreases, cfg: Config = CORNERS): ColumnCreases[] {
  const reference = (values: number[]) => {
    const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(0.75 * (sorted.length - 1))] : 0;
  };
  const floorRate = reference(photo.columns.flatMap((c) => (c.floor === null ? [] : [c.floorSlope])));
  const ceilingRate = reference(photo.columns.flatMap((c) => (c.ceiling === null ? [] : [c.ceilingSlope])));
  return photo.columns.map((c) => ({
    ...c,
    floor: c.floor !== null && c.floorJoined && c.floorSlope >= cfg.minRateShare * floorRate ? c.floor : null,
    ceiling:
      c.ceiling !== null && c.ceilingJoined && c.ceilingSlope >= cfg.minRateShare * ceilingRate ? c.ceiling : null,
  }));
}

/** Where the ray through a point of the picture meets the level plane at `planeY` (x z), or null. */
function planePoint(place: ArPlace, planeY: number, x: number, y: number, cfg: Config): Vec2 | null {
  const { origin: o, direction: d } = worldRay(place, x, y);
  if (Math.abs(d[1]) < 1e-6) return null;
  const s = (planeY - o[1]) / d[1];
  if (!(s > 0) || s > cfg.maxReachM) return null;
  return [o[0] + s * d[0], o[2] + s * d[2]];
}

/**
 * The ceiling's height (session space) from columns with both creases: the floor crease gives
 * the wall's distance along the column's direction, the ceiling crease's ray how high it is
 * there. The middle value over the walk; null with too few.
 */
export function ceilingFromCreases(
  photos: readonly PhotoCreases[],
  floorY: number,
  cfg: Config = CORNERS,
): number | null {
  const heights: number[] = [];
  for (const photo of photos) {
    const { place } = photo;
    for (const c of trustedCreases(photo, cfg)) {
      if (c.floor === null || c.ceiling === null) continue;
      const foot = planePoint(place, floorY, c.x, c.floor, cfg);
      if (!foot) continue;
      const { origin: o, direction: d } = worldRay(place, c.x, c.ceiling);
      const level = Math.hypot(d[0], d[2]);
      if (!(d[1] > 0) || level < 1e-6) continue;
      const along = ((foot[0] - o[0]) * d[0] + (foot[1] - o[2]) * d[2]) / level;
      if (!(along > 0)) continue;
      const y = o[1] + (d[1] / level) * along;
      if (y - floorY >= cfg.minCeilingM && y - floorY <= cfg.maxCeilingM) heights.push(y);
    }
  }
  return heights.length >= cfg.minCeilingColumns ? median(heights) : null;
}

/**
 * The ceiling's height (session space) when no column showed both creases well enough: the height
 * at which the ceiling creases, cast onto it, fall on the walls found from the floor creases. Tried
 * every few centimeters between `minCeilingM` and `maxCeilingM` above the floor; null when too few
 * fall on a wall at any height.
 */
export function ceilingByAlignment(
  photos: readonly PhotoCreases[],
  floorY: number,
  cfg: Config = CORNERS,
): number | null {
  const walls = findWallLines(creaseSamples(photos, floorY, null, cfg), cfg);
  if (!walls.length) return null;
  let best: { y: number; count: number } | null = null;
  for (let h = cfg.minCeilingM; h <= cfg.maxCeilingM + 1e-9; h += cfg.ceilingStepM) {
    const tops = creaseSamples(photos, floorY, floorY + h, cfg).filter((s) => s.kind === 'top');
    const count = tops.filter((s) => walls.some((w) => inliers([s], w.at, w.normal, cfg).length > 0)).length;
    if (!best || count > best.count) best = { y: floorY + h, count };
  }
  return best && best.count >= cfg.minCeilingColumns ? best.y : null;
}

/** Each crease cast onto its plane: a point of a wall's foot or top, with the camera that saw it. */
export function creaseSamples(
  photos: readonly PhotoCreases[],
  floorY: number,
  ceilingY: number | null,
  cfg: Config = CORNERS,
): WallSample[] {
  const samples: WallSample[] = [];
  for (const photo of photos) {
    const { shot, place } = photo;
    const c3 = cameraCenter(place);
    const from: Vec2 = [c3[0], c3[2]];
    for (const c of trustedCreases(photo, cfg)) {
      const foot = c.floor === null ? null : planePoint(place, floorY, c.x, c.floor, cfg);
      if (foot) samples.push({ p: foot, from, shot, kind: 'foot' });
      const top = c.ceiling === null || ceilingY === null ? null : planePoint(place, ceilingY, c.x, c.ceiling, cfg);
      if (top) samples.push({ p: top, from, shot, kind: 'top' });
    }
  }
  return samples;
}

/** AR hits on upright surfaces above the floor, as points of walls seen from their normal's side. */
export function hitSamples(
  shots: readonly { hits: readonly SurfaceHit[] | null }[],
  floorY: number,
  cfg: Config = CORNERS,
): WallSample[] {
  const samples: WallSample[] = [];
  shots.forEach(({ hits }, shot) => {
    for (const { p, n } of hits ?? []) {
      const level = Math.hypot(n[0], n[2]);
      if (Math.abs(n[1]) > 0.5 || level < 1e-6 || p[1] - floorY < cfg.minHitHeightM) continue;
      samples.push({ p: [p[0], p[2]], from: [p[0] + n[0] / level, p[2] + n[2] / level], shot, kind: 'hit' });
    }
  });
  return samples;
}

/** A repeatable stream of numbers in [0, 1). */
function random(seed: number): () => number {
  let s = seed % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** The line through points with the least spread across it: its middle and unit direction. */
function fitLine(points: readonly Vec2[]): { at: Vec2; dir: Vec2 } {
  const n = points.length;
  const at: Vec2 = [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
  let sxx = 0;
  let sxz = 0;
  let szz = 0;
  for (const [x, z] of points) {
    sxx += (x - at[0]) ** 2;
    sxz += (x - at[0]) * (z - at[1]);
    szz += (z - at[1]) ** 2;
  }
  const angle = Math.atan2(2 * sxz, sxx - szz) / 2;
  return { at, dir: [Math.cos(angle), Math.sin(angle)] };
}

/** The samples on a line (within `inlierM`) seen from its `side` (the normal's sign). */
function inliers(samples: readonly WallSample[], at: Vec2, normal: Vec2, cfg: Config): WallSample[] {
  return samples.filter((s) => Math.abs(dot(sub(s.p, at), normal)) <= cfg.inlierM && dot(sub(s.from, at), normal) > 0);
}

/** A wall's line from its points, with its normal facing where they were seen from. */
function wallOf(points: readonly WallSample[]): WallLine {
  const { at, dir } = fitLine(points.map((s) => s.p));
  let normal: Vec2 = [-dir[1], dir[0]];
  const facing = points.reduce((sum, s) => sum + Math.sign(dot(sub(s.from, at), normal)), 0);
  if (facing < 0) normal = [-normal[0], -normal[1]];
  const along = points.map((s) => dot(sub(s.p, at), dir)).sort((a, b) => a - b);
  // A stray point or two does not stretch what was seen.
  const trim = Math.min(2, Math.floor(along.length / 10));
  return {
    at,
    dir,
    normal,
    from: along[trim],
    to: along[along.length - 1 - trim],
    points: points.length,
    tops: points.filter((s) => s.kind === 'top').length,
  };
}

/**
 * The walls the samples lie on, one after another: the line through two samples that most
 * samples lie on (seen from the same side) is fitted to them and taken, if enough photos saw it;
 * its samples are removed, and so on. Walls nearly square to the main direction are then squared.
 */
export function findWallLines(all: readonly WallSample[], cfg: Config = CORNERS, seed = 7): WallLine[] {
  const next = random(seed);
  let pool = [...all];
  const walls: WallLine[] = [];
  while (walls.length < cfg.maxWalls && pool.length >= cfg.minPoints) {
    let best: WallSample[] = [];
    for (let t = 0; t < cfg.tries; t++) {
      const a = pool[Math.floor(next() * pool.length)];
      const b = pool[Math.floor(next() * pool.length)];
      const d = sub(b.p, a.p);
      const length = Math.hypot(d[0], d[1]);
      if (length < cfg.minPairM) continue;
      let normal: Vec2 = [-d[1] / length, d[0] / length];
      if (dot(sub(a.from, a.p), normal) < 0) normal = [-normal[0], -normal[1]];
      const near = inliers(pool, a.p, normal, cfg);
      if (near.length > best.length) best = near;
    }
    if (best.length < cfg.minPoints) break;
    // Fitted, then its points taken again round the fitted line.
    const first = wallOf(best);
    const points = inliers(pool, first.at, first.normal, cfg);
    if (points.length < cfg.minPoints || new Set(points.map((s) => s.shot)).size < cfg.minShots) {
      pool = pool.filter((s) => !best.includes(s));
      continue;
    }
    walls.push(wallOf(points));
    pool = pool.filter((s) => !points.includes(s));
  }
  return squareUp(walls, cfg);
}

/**
 * Walls within `squareDeg` of the room's main direction (or square to it) turned onto it about
 * their middle: rooms are mostly square, and square walls meet in square corners.
 */
export function squareUp(walls: readonly WallLine[], cfg: Config = CORNERS): WallLine[] {
  if (!walls.length) return [];
  // The main direction, folded to a quarter turn: the mean of 4θ weighted by points.
  let sx = 0;
  let sy = 0;
  for (const w of walls) {
    const a = 4 * Math.atan2(w.dir[1], w.dir[0]);
    sx += w.points * Math.cos(a);
    sy += w.points * Math.sin(a);
  }
  const main = Math.atan2(sy, sx) / 4;
  return walls.map((w) => {
    const angle = Math.atan2(w.dir[1], w.dir[0]);
    const quarter = Math.round((angle - main) / (Math.PI / 2));
    const target = main + quarter * (Math.PI / 2);
    if (Math.abs(angle - target) > cfg.squareDeg * DEG) return w;
    const dir: Vec2 = [Math.cos(target), Math.sin(target)];
    let normal: Vec2 = [-dir[1], dir[0]];
    if (dot(normal, w.normal) < 0) normal = [-normal[0], -normal[1]];
    // What was seen stays where it was along the wall.
    const ends = [w.from, w.to].map((s) => dot([w.dir[0] * s, w.dir[1] * s], dir));
    return { ...w, dir, normal, from: Math.min(...ends), to: Math.max(...ends) };
  });
}

/** Where the ray from `center` along `u` meets a wall: how far, and how far along the wall. */
function crossing(center: Vec2, u: Vec2, wall: WallLine): { t: number; s: number } | null {
  const facing = dot(u, wall.normal);
  // The middle must be on the room's side, and the ray must run into the wall.
  if (dot(sub(center, wall.at), wall.normal) <= 0 || facing >= -1e-6) return null;
  const t = dot(sub(wall.at, center), wall.normal) / facing;
  const point: Vec2 = [center[0] + t * u[0], center[1] + t * u[1]];
  return { t, s: dot(sub(point, wall.at), wall.dir) };
}

/** The end of what was seen of a wall that lies more towards direction `u` from `center`. */
function endTowards(wall: WallLine, center: Vec2, u: Vec2): Vec2 {
  const ends = [wall.from, wall.to].map((s): Vec2 => [wall.at[0] + s * wall.dir[0], wall.at[1] + s * wall.dir[1]]);
  const toward = (p: Vec2) => dot(sub(p, center), u) / Math.max(1e-9, Math.hypot(p[0] - center[0], p[1] - center[1]));
  return toward(ends[0]) >= toward(ends[1]) ? ends[0] : ends[1];
}

/** Where two walls' lines meet, or null when they are near parallel. */
function meet(a: WallLine, b: WallLine): Vec2 | null {
  const det = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
  if (Math.abs(det) < 1e-6) return null;
  const d = sub(b.at, a.at);
  const s = (d[0] * b.dir[1] - d[1] * b.dir[0]) / det;
  return [a.at[0] + s * a.dir[0], a.at[1] + s * a.dir[1]];
}

/**
 * The room's outline from its walls, seen from `center` (the middle of the walk). Each direction
 * takes a wall that stands there (seen there, or within `reachM` of what was seen, `choose`),
 * among those whose top was seen when any of them was: a sofa's foot is a line too, but it has
 * no top and the wall behind it does. With no top seen at all the outline follows the nearest
 * feet, furniture included, as the points do. Going round, runs of one wall narrower than `minRunDeg`
 * are dropped, and each change of wall is a corner where the two meet (two corners and a short
 * step between them when they are near parallel). Directions where no wall stands are bridged:
 * the walls on either side meet across them. Null when that is not a room.
 */
export function outlineFromWalls(walls: readonly WallLine[], center: Vec2, cfg: Config = CORNERS): FoundRoom | null {
  if (walls.length < 3) return null;
  const steps = Math.round(360 / cfg.sweepStepDeg);
  const ray = (k: number): Vec2 => [Math.cos(k * cfg.sweepStepDeg * DEG), Math.sin(k * cfg.sweepStepDeg * DEG)];
  // Walls whose top was seen are the room's; furniture shows only its foot. Without any top seen
  // (no ceiling found), every wall counts.
  const anyTops = walls.some((w) => w.tops >= cfg.minTopPoints);
  const picks: number[] = [];
  let seen = 0;
  for (let k = 0; k < steps; k++) {
    const u = ray(k);
    const hits = walls.flatMap((wall, i) => {
      const hit = crossing(center, u, wall);
      if (!hit || hit.t > cfg.maxRangeM) return [];
      if (hit.s < wall.from - cfg.reachM || hit.s > wall.to + cfg.reachM) return [];
      return [{ wall: i, t: hit.t, top: wall.tops >= cfg.minTopPoints, seen: hit.s >= wall.from && hit.s <= wall.to }];
    });
    const chosen = choose(hits.filter((h) => h.top || !anyTops));
    // A direction where no wall stands (one seen nowhere) is bridged by its neighbors.
    if (!chosen) {
      picks.push(-1);
      continue;
    }
    picks.push(chosen.wall);
    if (chosen.seen) seen++;
  }

  // Runs of one wall round the circle, the narrow ones merged into their neighbors.
  let runs = mergeSame(toRuns(picks).filter((r) => r.wall >= 0));
  for (;;) {
    if (runs.length <= 3) break;
    const narrow = runs.reduce((m, r, i) => (r.length < runs[m].length ? i : m), 0);
    if (runs[narrow].length * cfg.sweepStepDeg >= cfg.minRunDeg) break;
    const prev = runs[(narrow - 1 + runs.length) % runs.length];
    prev.length += runs[narrow].length;
    runs.splice(narrow, 1);
    runs = mergeSame(runs);
  }
  if (runs.length < 3) return null;

  const corners: Vec2[] = [];
  for (let i = 0; i < runs.length; i++) {
    const a = walls[runs[i].wall];
    const b = walls[runs[(i + 1) % runs.length].wall];
    const cos = Math.abs(dot(a.dir, b.dir));
    const at = meet(a, b);
    if (at && cos < Math.cos(cfg.minCornerAngleDeg * DEG)) {
      corners.push(at);
      continue;
    }
    const edge = runs[i].start + runs[i].length;
    const next = runs[(i + 1) % runs.length];
    if (edge % steps !== next.start) {
      // Near parallel across directions where no wall stood (a wall seen nowhere): each ends
      // where it was last seen towards the gap, and the missing wall joins those ends.
      const gap = ray(Math.round(edge + ((((next.start - edge) % steps) + steps) % steps) / 2) % steps);
      corners.push(endTowards(a, center, gap), endTowards(b, center, gap));
      continue;
    }
    // Near parallel: a step where the direction between the two runs meets each wall.
    const u = ray(edge % steps);
    const ha = crossing(center, u, a);
    const hb = crossing(center, u, b);
    if (!ha || !hb) return null;
    corners.push(
      [center[0] + ha.t * u[0], center[1] + ha.t * u[1]],
      [center[0] + hb.t * u[0], center[1] + hb.t * u[1]],
    );
  }
  if (corners.some((c) => Math.hypot(c[0] - center[0], c[1] - center[1]) > cfg.maxRangeM)) return null;
  if (Math.abs(polygonArea(corners)) < LAYOUT.minArea || selfCrossing(corners)) return null;
  const used = [...new Set(runs.map((r) => r.wall))].map((i) => walls[i]);
  return { corners, walls: used, seenShare: seen / steps };
}

/**
 * The wall a direction meets among some candidates: the nearest one seen there, else the nearest
 * one reached past what was seen of it. A wall seen there wins because past a corner the next
 * wall's line runs on outside the room; the nearest because the room's walls bound it, and walls
 * of the next room seen through a door lie beyond them. Furniture is kept out beforehand (it has
 * no top), so the nearest is not a sofa.
 */
function choose<T extends { t: number; seen: boolean }>(hits: readonly T[]): T | null {
  const seen = hits.filter((h) => h.seen);
  const pool = seen.length ? seen : hits;
  return pool.length ? pool.reduce((a, b) => (b.t < a.t ? b : a)) : null;
}

interface Run {
  wall: number;
  start: number;
  length: number;
}

/** Consecutive equal picks round the circle as runs, the last joined to the first when they match. */
function toRuns(picks: readonly number[]): Run[] {
  const runs: Run[] = [];
  picks.forEach((wall, k) => {
    const last = runs[runs.length - 1];
    if (last && last.wall === wall) last.length++;
    else runs.push({ wall, start: k, length: 1 });
  });
  return mergeSame(runs);
}

/** Neighboring runs of the same wall (also across the end of the circle) made one. */
function mergeSame(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && last.wall === r.wall) last.length += r.length;
    else out.push({ ...r });
  }
  if (out.length > 1 && out[0].wall === out[out.length - 1].wall) {
    const last = out.pop()!;
    out[0] = { wall: last.wall, start: last.start, length: last.length + out[0].length };
  }
  return out;
}

/** What the walk gives the search: the photos' creases, the floor, and what else is known. */
export interface CornerInput {
  creases: readonly PhotoCreases[];
  floorY: number;
  /** The ceiling's height (session space) when a tape or AR gave it; else it comes from the creases. */
  ceilingY: number | null;
  /** Every photo's camera, to find the middle of the walk. */
  cameras: readonly Vec3[];
  /** AR hits of every photo, for the upright ones. */
  hits?: readonly { hits: readonly SurfaceHit[] | null }[];
}

/** What the search found: the room (null when none came out), the ceiling used, and how much it had to go on. */
export interface CornerSearch {
  room: FoundRoom | null;
  ceilingY: number | null;
  /** Points of walls seen (creases cast, AR hits), and walls found from them. */
  samples: number;
  walls: number;
}

/** The room found from the walk's photos, the ceiling used, and how much evidence there was. */
export function findRoomCorners(input: CornerInput, cfg: Config = CORNERS): CornerSearch {
  const ceilingY =
    input.ceilingY ??
    ceilingFromCreases(input.creases, input.floorY, cfg) ??
    ceilingByAlignment(input.creases, input.floorY, cfg);
  const samples = [
    ...creaseSamples(input.creases, input.floorY, ceilingY, cfg),
    ...hitSamples(input.hits ?? [], input.floorY, cfg),
  ];
  const walls = findWallLines(samples, cfg);
  const n = input.cameras.length;
  const center: Vec2 = n
    ? [input.cameras.reduce((s, c) => s + c[0], 0) / n, input.cameras.reduce((s, c) => s + c[2], 0) / n]
    : [0, 0];
  const room = n ? outlineFromWalls(walls, center, cfg) : null;
  return { room, ceilingY, samples: samples.length, walls: walls.length };
}

/**
 * The room found, as a trace in the walk's session space (`room-trace.ts`), so the processing
 * builds it as it builds a traced room. Doors and windows are left to be found in the photos.
 */
export function foundTrace(room: FoundRoom, floorY: number, heightM: number | null): SessionTrace {
  return {
    floorY,
    corners: room.corners.map(([x, z]): Vec3 => [x, floorY, z]),
    heightM,
    openings: [],
    openingsMarked: false,
  };
}

/** The floor's height (session space) over the whole walk, from the AR hits facing up; null with too few. */
export function walkFloor(
  shots: readonly { place: ArPlace | null; hits: readonly SurfaceHit[] | null }[],
): number | null {
  const level = new FloorLevel();
  for (const { place, hits } of shots) if (place && hits) level.add(hits, cameraCenter(place)[1]);
  return level.height();
}

/**
 * The size a photo is given to the depth model at: as tall as `PHOTO_DEPTH`'s picture, its width
 * keeping the photo's shape, both multiples of the model's 14-pixel patch.
 */
export function depthInputSize(width: number, height: number): { width: number; height: number } {
  const tall = PHOTO_DEPTH.inputHeight;
  const wide = Math.max(14, Math.round((tall * width) / Math.max(1, height) / 14) * 14);
  return { width: Math.min(wide, 2 * tall), height: tall };
}

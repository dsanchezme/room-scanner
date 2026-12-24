import { cameraCenter, worldRay, type ArPlace } from './ar';
import { median } from './depth-probe';
import { sampleMap, type ValueMap } from './photo-depth';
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
  /** The floor's heights are counted in steps of this (meters), and each height with those within this. */
  floorBinM: 0.01,
  floorWindowM: 0.02,
  /** The floor is the lowest height with at least this share of the hits of the busiest one. */
  floorPeakShare: 0.3,
  /** Points of the wall's foot farther than this from the line are left out of it (meters). */
  lineToleranceM: 0.03,
  /** Points the line needs at least. */
  minPoints: 4,
  /** A point of the floor under the reticle counts up to this far along the ray (meters). */
  maxReachM: 5,
  /** Two points of a wall's foot marked with the reticle must be at least this far apart (meters). */
  footGapM: 0.3,
} as const;

/**
 * ARCore's floor height (session space), kept over a whole session: the heights of the hits facing
 * up well below the camera, counted in centimeter steps. The floor is the lowest height with
 * plenty of hits (a share of the busiest one), so a bed or a table looked at for a while does not
 * move it, and a few stray hits below it do not either.
 */
export class FloorLevel {
  private readonly counts = new Map<number, number>();
  private total = 0;

  constructor(private readonly cfg = FLOOR_LINE) {}

  /** Counts the hits that face up and lie well below the camera (`cameraY`, session space). */
  add(hits: readonly SurfaceHit[], cameraY: number) {
    for (const h of hits) {
      if (h.n[1] < this.cfg.floorNormal || h.p[1] > cameraY - this.cfg.floorBelowM) continue;
      const bin = Math.round(h.p[1] / this.cfg.floorBinM);
      this.counts.set(bin, (this.counts.get(bin) ?? 0) + 1);
      this.total++;
    }
  }

  /** Forgets the floor seen so far, to find it again (when the one found cannot be right). */
  reset() {
    this.counts.clear();
    this.total = 0;
  }

  /** The floor's height, or null with too few hits yet. */
  height(): number | null {
    const cfg = this.cfg;
    if (this.total < cfg.minFloorHits) return null;
    const bins = [...this.counts.keys()].sort((a, b) => a - b);
    const reach = Math.round(cfg.floorWindowM / cfg.floorBinM);
    const around = (bin: number) => {
      let count = 0;
      let sum = 0;
      for (let k = bin - reach; k <= bin + reach; k++) {
        const c = this.counts.get(k) ?? 0;
        count += c;
        sum += c * k;
      }
      return { count, sum };
    };
    const support = bins.map((bin) => around(bin).count);
    const most = Math.max(...support);
    let i = support.findIndex((s) => s >= Math.max(cfg.minFloorHits, cfg.floorPeakShare * most));
    if (i < 0) return null;
    // From the lowest busy height up to the top of its own hill.
    while (i + 1 < bins.length && bins[i + 1] - bins[i] <= reach && support[i + 1] > support[i]) i++;
    const { count, sum } = around(bins[i]);
    return (sum / count) * cfg.floorBinM;
  }
}

/** The floor's height from some surface hits (see `FloorLevel`); null with too few. */
export function floorHeight(hits: readonly SurfaceHit[], cameraY: number, cfg = FLOOR_LINE): number | null {
  const level = new FloorLevel(cfg);
  level.add(hits, cameraY);
  return level.height();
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
  return creaseFit(map, x, cfg)?.y ?? null;
}

/** A crease down one column (`creaseAt`): where, and how fast the model's value changes below it. */
export interface CreaseFit {
  /** Where the crease is, a share of the picture's height. */
  y: number;
  /**
   * The slope of the run below it (the model's value per share of the picture's height). Over a
   * level plane it is the same in every column of one picture and grows with how far the plane is
   * below the camera, so a crease whose run below it is much flatter than the floor's is on
   * something higher up, such as a sofa's seat meeting the wall.
   */
  slope: number;
  /**
   * The two runs meet at the crease, as a floor meets a wall. False when they pass each other
   * with a jump between them: one thing standing in front of another (a wardrobe's top against
   * the wall behind it), not a crease of the room.
   */
  joined: boolean;
}

/** `creaseAt` with the slope of the run below the crease, and whether its two runs meet. */
export function creaseFit(map: ValueMap, x: number, cfg = FLOOR_LINE): CreaseFit | null {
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
  if (best.k - margin < half || best.k + margin > rows - half) return { y: split, slope: best.floor, joined: true };
  const wall = lineFit(run(0, best.k - margin));
  const floor = lineFit(run(best.k + margin, rows));
  if (!(floor.slope - wall.slope > 0)) return { y: split, slope: best.floor, joined: false };
  const cross = (wall.intercept - floor.intercept) / (floor.slope - wall.slope);
  const joined = Math.abs(cross - split) <= 2 * cfg.blur;
  return { y: joined ? cross : split, slope: floor.slope, joined };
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
  /** The wall's foot on the floor (session space: x and z). */
  line: FloorLine;
  /** Where the creases were in the picture, and which the line kept: to see what was found. */
  foot: FootCrease[];
}

/**
 * The wall in front of the camera from the creases of the picture's columns cast onto the floor
 * (`floorY`, session space). The line through the foot's points is the one most points lie on
 * (every pair proposes one), then fitted to those points. Null when too few agree.
 */
export function wallFromFloor(map: ValueMap, place: ArPlace, floorY: number, cfg = FLOOR_LINE): FloorWall | null {
  const foot = footPoints(map, place, floorY, cfg);
  const points = foot.flatMap((c) => (c.point ? [c.point] : []));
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
  for (const crease of foot) crease.kept = crease.point !== null && best.includes(crease.point);
  return {
    distanceM: Math.abs(offset(line, [center[0], center[2]])),
    straightM,
    creases: foot.length,
    used: best.length,
    line,
    foot,
  };
}

/** A crease found down one column of the picture: where (shares of its width and height), and its point on the floor. */
export interface FootCrease {
  x: number;
  y: number;
  /** Where it meets the floor (session space: x and z); null when its ray does not. */
  point: [number, number] | null;
  /** The wall's line went through it. */
  kept: boolean;
}

/**
 * The creases found down the picture's columns, each cast onto the floor as a point of the wall's
 * foot (session space: x and z). Also tells why a wall was not found.
 */
export function footPoints(map: ValueMap, place: ArPlace, floorY: number, cfg = FLOOR_LINE): FootCrease[] {
  const foot: FootCrease[] = [];
  for (let c = 0; c < cfg.columns; c++) {
    const x = cfg.fromX + ((cfg.toX - cfg.fromX) * c) / (cfg.columns - 1);
    const y = creaseAt(map, x, cfg);
    if (y !== null) foot.push({ x, y, point: floorPoint(place, floorY, x, y, cfg), kept: false });
  }
  return foot;
}

/**
 * Where the ray through a point of the picture (shares of its width and height; the middle by
 * default, the reticle) meets the floor at `floorY` (session space: x and z). Null when it looks
 * up or level, or meets the floor too far away to trust.
 */
export function floorPoint(
  place: ArPlace,
  floorY: number,
  x = 0.5,
  y = 0.5,
  cfg: { maxReachM: number } = FLOOR_LINE,
): [number, number] | null {
  const { origin: o, direction: d } = worldRay(place, x, y);
  if (d[1] >= -1e-6) return null;
  const s = (floorY - o[1]) / d[1];
  if (!(s > 0) || s * Math.hypot(d[0], d[1], d[2]) > cfg.maxReachM) return null;
  return [o[0] + s * d[0], o[2] + s * d[2]];
}

/** A line on the floor (session space: x and z): a point on it and its unit normal. */
export interface FloorLine {
  at: [number, number];
  normal: [number, number];
}
type Line = FloorLine;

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

/**
 * The wall through two points of its foot marked with the reticle on ARCore's floor: the user
 * sees where the floor meets the wall and aims at it, so no model is needed. Null when the points
 * are too close for their direction to be trusted.
 */
export function footWall(a: [number, number], b: [number, number], cfg = FLOOR_LINE): FloorLine | null {
  return Math.hypot(b[0] - a[0], b[1] - a[1]) >= cfg.footGapM ? lineThrough(a, b) : null;
}

/**
 * The phone's edge laid against a wall: the side of the phone nearest its camera touches the wall
 * while the camera looks along it into the room, so ARCore keeps tracking and the user sees the
 * screen. The wall's surface is then the camera's position moved sideways to that edge: by the
 * camera's own right axis (the screen's right in portrait), however the phone is turned. Two
 * touches of a wall give its line. Nothing in the picture is read: only where ARCore puts the phone.
 */
export const EDGE_TOUCH = {
  /**
   * From the camera to the phone's right edge as seen from the screen (meters): a first guess for
   * phones whose rear camera sits near that edge, such as the Galaxy A22 (the tape check fits it).
   */
  offsetM: 0.02,
  /** The phone counts as upright when its long side is within this of vertical (degrees). */
  maxTiltDeg: 25,
  /** The offsets the tape check tries (meters). */
  fitFromM: -0.1,
  fitToM: 0.12,
  fitStepM: 0.001,
} as const;

/** Where the camera was at a touch, and the way to the phone's right edge (x and z; a unit vector). */
export interface EdgeTouch {
  camera: [number, number];
  side: [number, number];
}

/** A touch from where the camera is, or null when the phone is not held upright (portrait). */
export function edgeTouch(place: ArPlace, cfg = EDGE_TOUCH): EdgeTouch | null {
  const m = place.view;
  // The camera's up axis (the screen's top in portrait) must be near vertical.
  if (m[5] < Math.cos((cfg.maxTiltDeg * Math.PI) / 180)) return null;
  const length = Math.hypot(m[0], m[2]);
  if (length < 0.5) return null;
  return { camera: [m[12], m[14]], side: [m[0] / length, m[2] / length] };
}

/** The point of the wall a touch gives: the camera moved to the phone's edge (x and z). */
export const touchPoint = (touch: EdgeTouch, offsetM: number = EDGE_TOUCH.offsetM): [number, number] => [
  touch.camera[0] + touch.side[0] * offsetM,
  touch.camera[1] + touch.side[1] * offsetM,
];

/** The wall through two touches of it, or null when they are too close to give its direction. */
export function touchWall(
  a: EdgeTouch,
  b: EdgeTouch,
  offsetM: number = EDGE_TOUCH.offsetM,
  cfg = FLOOR_LINE,
): FloorLine | null {
  return footWall(touchPoint(a, offsetM), touchPoint(b, offsetM), cfg);
}

/**
 * The camera-to-edge offset that best fits a tape laid square to the wall (the least squared
 * errors over every wall touched and every mark), and the worst error with it: the phone's own
 * value, found once. Null without touches or marks.
 */
export function fitTouchOffset(
  pairs: readonly (readonly [EdgeTouch, EdgeTouch])[],
  marks: readonly TapeMark[],
  cfg = EDGE_TOUCH,
): { offsetM: number; worstM: number } | null {
  if (!pairs.length || !marks.length) return null;
  let best: { offsetM: number; worstM: number; sum: number } | null = null;
  const steps = Math.round((cfg.fitToM - cfg.fitFromM) / cfg.fitStepM);
  for (let i = 0; i <= steps; i++) {
    const offsetM = cfg.fitFromM + i * cfg.fitStepM;
    const lines = pairs.flatMap(([a, b]) => {
      const line = touchWall(a, b, offsetM);
      return line ? [line] : [];
    });
    if (!lines.length) continue;
    const errors = lines.flatMap((line) => marks.map((mark) => lineDistance(line, mark.point) - mark.meters));
    const sum = errors.reduce((s, e) => s + e * e, 0);
    if (!best || sum < best.sum) best = { offsetM, worstM: Math.max(...errors.map(Math.abs)), sum };
  }
  return best && { offsetM: best.offsetM, worstM: best.worstM };
}

/** How far a point of the floor (x and z) is from a wall's foot, square to it (meters). */
export function lineDistance(line: FloorLine, point: readonly [number, number]): number {
  return Math.abs(offset(line, [point[0], point[1]]));
}

/** A mark of a tape laid on the floor square to the wall from its foot: its reading and where ARCore found it. */
export interface TapeMark {
  meters: number;
  /** The point of the floor (session space: x and z). */
  point: [number, number];
}

/**
 * The wall where a tape laid on the floor square to it puts it: each mark moved back along the
 * tape by its reading is a point of the wall's foot. Null with fewer than two marks.
 */
export function tapeWall(marks: readonly TapeMark[]): FloorLine | null {
  if (marks.length < 2) return null;
  const tape = fitLine(marks.map((m) => m.point));
  // Along the tape, from its low readings to its high ones.
  let along: [number, number] = [tape.normal[1], -tape.normal[0]];
  const low = marks.reduce((a, b) => (a.meters <= b.meters ? a : b));
  const high = marks.reduce((a, b) => (a.meters >= b.meters ? a : b));
  if ((high.point[0] - low.point[0]) * along[0] + (high.point[1] - low.point[1]) * along[1] < 0) {
    along = [-along[0], -along[1]];
  }
  const feet = marks.map((m) => [m.point[0] - along[0] * m.meters, m.point[1] - along[1] * m.meters]);
  return {
    at: [feet.reduce((s, p) => s + p[0], 0) / feet.length, feet.reduce((s, p) => s + p[1], 0) / feet.length],
    normal: along,
  };
}

/**
 * How high above the floor (`floorY`) the ray through a point of the picture meets a wall standing
 * on `wall` (meters); null when it runs along the wall or away from it.
 */
export function heightOnWall(place: ArPlace, x: number, y: number, wall: FloorLine, floorY: number): number | null {
  const { origin: o, direction: d } = worldRay(place, x, y);
  const across = d[0] * wall.normal[0] + d[2] * wall.normal[1];
  if (Math.abs(across) < 1e-6) return null;
  const s = ((wall.at[0] - o[0]) * wall.normal[0] + (wall.at[1] - o[2]) * wall.normal[1]) / across;
  return s > 0 ? o[1] + s * d[1] - floorY : null;
}

/**
 * The middle height above the floor of the creases a wall's line kept, on the wall the tape gives:
 * how far up the wall the model took its foot to be (0 when it found the foot itself).
 */
export function creaseHeight(
  foot: readonly FootCrease[],
  place: ArPlace,
  wall: FloorLine,
  floorY: number,
): number | null {
  const heights = foot
    .filter((c) => c.kept)
    .map((c) => heightOnWall(place, c.x, c.y, wall, floorY))
    .filter((h): h is number => h !== null);
  return heights.length ? median(heights) : null;
}

/** The bounds of the wall check's verdict: decision criteria, not measurements. */
export const WALL_CHECK = {
  /**
   * Good: every tape mark within this of its reading (meters)… A wall found off by some
   * centimeters is off by those at every mark, so the bound is a length, not a share.
   */
  goodErrorM: 0.02,
  /** …and the wall's foot found within this spread between measurements (meters). */
  goodSpreadM: 0.02,
  usableErrorM: 0.05,
  usableSpreadM: 0.05,
} as const;

/** How the walls found agree with the tape and with each other. */
export interface WallCheck {
  /** For each wall measured, for each tape mark: the distance found minus the tape's (meters). */
  errors: number[][];
  /** The worst error, either way (meters); null without tape marks. */
  worstM: number | null;
  /**
   * How much the wall's foot moved between measurements: the spread (standard deviation) of its
   * distance from one point of the floor (the first tape mark, or the middle of the lines), and of
   * its direction (degrees). Null with fewer than two measurements.
   */
  spreadM: number | null;
  angleSpreadDeg: number | null;
  verdict: 'good' | 'usable' | 'poor' | 'unknown';
}

/**
 * Checks the wall's foot found in several pictures against a tape laid on the floor square to the
 * wall (each mark's distance to the line against its reading) and against each other (how much
 * the line moves from one picture to the next, which needs no tape at all). Both are in ARCore's
 * floor, so how the phone was held does not count.
 */
export function checkWalls(lines: readonly FloorLine[], marks: readonly TapeMark[], cfg = WALL_CHECK): WallCheck {
  const errors = lines.map((line) => marks.map((mark) => lineDistance(line, mark.point) - mark.meters));
  const sizes = errors.flat().map(Math.abs);
  const worstM = sizes.length ? Math.max(...sizes) : null;
  let spreadM: number | null = null;
  let angleSpreadDeg: number | null = null;
  if (lines.length >= 2) {
    const ref: [number, number] = marks.length
      ? marks[0].point
      : [lines.reduce((s, l) => s + l.at[0], 0) / lines.length, lines.reduce((s, l) => s + l.at[1], 0) / lines.length];
    // Signed, with every normal turned the first one's way, so lines on either side of the point count apart.
    const first = lines[0].normal;
    spreadM = deviation(
      lines.map((line) => Math.sign(line.normal[0] * first[0] + line.normal[1] * first[1] || 1) * offset(line, ref)),
    );
    // Directions are the same either way round: compare them on doubled angles.
    const doubled = lines.map((l) => 2 * Math.atan2(l.normal[1], l.normal[0]));
    const mean = Math.atan2(
      doubled.reduce((s, a) => s + Math.sin(a), 0),
      doubled.reduce((s, a) => s + Math.cos(a), 0),
    );
    const turns = doubled.map((a) => Math.atan2(Math.sin(a - mean), Math.cos(a - mean)) / 2);
    angleSpreadDeg = (deviation(turns) * 180) / Math.PI;
  }
  const within = (error: number, spread: number) =>
    (worstM === null || worstM <= error) && (spreadM === null || spreadM <= spread);
  const verdict =
    worstM === null && spreadM === null
      ? 'unknown'
      : within(cfg.goodErrorM, cfg.goodSpreadM)
        ? 'good'
        : within(cfg.usableErrorM, cfg.usableSpreadM)
          ? 'usable'
          : 'poor';
  return { errors, worstM, spreadM, angleSpreadDeg, verdict };
}

/** The standard deviation of some values (about their mean). */
function deviation(values: readonly number[]): number {
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
}

/** Tape marks the check asks for (1, 2 and 3 meters), and walls measured from different spots. */
export const TAPE_MARKS_ASKED = 3;
export const WALLS_ASKED = 4;

/** How the wall is measured in one test: the phone's edge laid on it, the reticle on its foot, or a photo. */
export type WallMethod = 'touch' | 'foot' | 'photo';
export const WALL_METHODS: readonly WallMethod[] = ['touch', 'foot', 'photo'];

/**
 * Bounds that tell a measurement of another wall, a tape misread and a floor height that cannot be:
 * decision criteria, not measurements. A wall measured well is within centimeters and a degree or
 * two of the tape's; on the phone, walls measured by mistake (another wall, or the curtain in front
 * of it) were 17° or more off, or 0.9 m away and more.
 */
export const WALL_GUARD = {
  /** The wall measured must be this close to square with the tape (degrees)… */
  maxTurnDeg: 10,
  /** …and pass this close to where the tape starts (meters). */
  maxOffM: 0.4,
  /** A meter of the tape read between two pairs of marks may differ by this much (meters). */
  maxGapDiffM: 0.06,
  /** A phone held more than this above the floor found means the floor is wrong (meters). */
  maxPhoneM: 2,
} as const;

/** Whether a wall measured is the one where the tape starts, and if not, why not. */
export type TapeWallFit =
  { ok: true } | { ok: false; reason: 'turned'; deg: number } | { ok: false; reason: 'far'; offM: number };

/**
 * Checks that a wall measured is the one where the tape starts (`tapeWall`): square with the tape
 * and passing near the tape's zero. Null with fewer than two tape marks (nothing to check against).
 */
export function onTapeWall(line: FloorLine, marks: readonly TapeMark[], cfg = WALL_GUARD): TapeWallFit | null {
  const taped = tapeWall(marks);
  if (!taped) return null;
  const cos = Math.abs(line.normal[0] * taped.normal[0] + line.normal[1] * taped.normal[1]);
  const deg = (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
  if (deg > cfg.maxTurnDeg) return { ok: false, reason: 'turned', deg };
  const offM = lineDistance(line, taped.at);
  if (offM > cfg.maxOffM) return { ok: false, reason: 'far', offM };
  return { ok: true };
}

/**
 * The length one meter of the tape reads between each pair of neighboring marks (meters), and
 * whether they agree: marks misread (the reticle beside a mark, or a floor height off) do not.
 * Null with fewer than three marks.
 */
export function tapeGaps(marks: readonly TapeMark[], cfg = WALL_GUARD): { gapsM: number[]; even: boolean } | null {
  if (marks.length < 3) return null;
  const sorted = [...marks].sort((a, b) => a.meters - b.meters);
  const gapsM = sorted.slice(1).map((m, i) => {
    const prev = sorted[i];
    return Math.hypot(m.point[0] - prev.point[0], m.point[1] - prev.point[1]) / (m.meters - prev.meters);
  });
  return { gapsM, even: Math.max(...gapsM) - Math.min(...gapsM) <= cfg.maxGapDiffM };
}

/** Whether the phone's height above the floor found cannot be right: the floor found is wrong. */
export const floorLooksWrong = (phoneM: number, cfg = WALL_GUARD) => phoneM > cfg.maxPhoneM;

/** What to aim at now, shown above the step: the floor, the tape, the tape's wall or its foot. */
export type WallTarget = 'floor' | 'tape' | 'wall' | 'foot';

/** The one instruction shown over the camera in the wall check, as an i18n key and its values. */
export interface WallTestStep {
  key:
    | 'wallTest.step.locate'
    | 'wallTest.step.floor'
    | 'wallTest.step.busy'
    | 'wallTest.step.tape'
    | 'wallTest.step.touch.first'
    | 'wallTest.step.touch.again'
    | 'wallTest.step.touch.second'
    | 'wallTest.step.foot.first'
    | 'wallTest.step.foot.again'
    | 'wallTest.step.foot.second'
    | 'wallTest.step.photo.first'
    | 'wallTest.step.photo.again'
    | 'wallTest.step.done';
  values?: Record<string, number>;
  target: WallTarget | null;
  /** The one button offered besides finishing: mark the tape, or measure the wall the chosen way. */
  action: 'tape' | WallMethod | null;
}

/** Where the wall check stands. */
export interface WallTestState {
  /** ARCore knows where the camera is. */
  located: boolean;
  /** ARCore's floor height is known: the tape marks and the wall's foot are taken on it. */
  floorFound: boolean;
  method: WallMethod;
  tapeMarks: number;
  /** Walls measured the chosen way. */
  measured: number;
  /** The first point (or touch) of a measurement is taken and the second is awaited. */
  pending: boolean;
  /** A mark or a measurement is being taken. */
  busy: boolean;
}

/**
 * What the user should do now, one thing at a time: get located; find the floor; mark the tape at
 * 1, 2 and 3 meters; then measure the tape's wall the chosen way from several spots (two points or
 * touches each, but a photo), each step saying which measurement and which point it is; then
 * finish, or measure more.
 */
export function wallTestStep({
  located,
  floorFound,
  method,
  tapeMarks,
  measured,
  pending,
  busy,
}: WallTestState): WallTestStep {
  if (busy) return { key: 'wallTest.step.busy', target: null, action: null };
  if (!located) return { key: 'wallTest.step.locate', target: null, action: null };
  if (!floorFound) return { key: 'wallTest.step.floor', target: 'floor', action: null };
  if (tapeMarks < TAPE_MARKS_ASKED) {
    return { key: 'wallTest.step.tape', values: { meters: tapeMarks + 1 }, target: 'tape', action: 'tape' };
  }
  const target = method === 'touch' ? 'wall' : 'foot';
  const values = { n: measured + 1, asked: WALLS_ASKED };
  if (pending && method !== 'photo') return { key: `wallTest.step.${method}.second`, values, target, action: method };
  if (measured >= WALLS_ASKED)
    return { key: 'wallTest.step.done', values: { n: measured }, target: null, action: method };
  const key = `wallTest.step.${method}.${measured === 0 ? 'first' : 'again'}` as const;
  return { key, values, target, action: method };
}

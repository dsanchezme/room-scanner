import { cameraCenter, type ArPlace, type ArRay } from './ar';
import type { Vec3 } from './hull';
import type { MessageKey } from './i18n';
import { columnSides, parseColumns, type Column, type ColumnShape } from './plan-columns';

/**
 * A room's floor plan drawn on the phone with AR tracking (ARCore through WebXR): the user finds
 * the floor, puts the aim circle on each corner where the floor meets the walls, going round the
 * room, and closes the outline at the first corner; then aims at the top edge of a wall for the
 * ceiling height, and at two opposite corners of each door and window on its wall. No photos, no
 * PC: the tracking gives every point in meters. Pure, so every rule is unit tested; the screen
 * is `views/plan-trace.ts`, alone (`views/plan-draw.ts`) or at the start of a walk (`ar-walk.ts`).
 *
 * Why corners on the floor and not hit tests on the walls: ARCore finds floors quickly but often
 * misses plain walls, and the line where floor and wall meet is easy to aim at. Once the floor's
 * height is known, the ray through the aim circle meets the floor's plane at the corner, with no
 * further hit test. The height comes the same way: the ray meets the vertical plane of the wall it
 * points at, and the height of that point above the floor is the ceiling's.
 *
 * When a corner cannot be aimed at on the floor (furniture stands in it), it comes from two
 * sights of its vertical edge from two places (`cornerFromSights`). A door or window may start or
 * end right at a corner of the room (`onOneWall`). When the tracking loses itself, the outline is
 * moved back onto the room from the last two corners aimed at again (`realignment`). A room under
 * a sloping roof gets a height at each corner: the user aims at the top of each corner's vertical
 * edge (`aimAtCornerTop`). An arch (a doorless opening) is marked like a door; a round-topped one
 * gets a semicircular top over the springing line aimed at (`openingFrom`, `openingShape`).
 *
 * Every size from a plan is ESTIMATED: tape values (MEASURED) always win.
 *
 * Plan coordinates: meters, seen from above, x to the right and y down the page (the session's
 * z). The first corner is at the origin and the first wall runs along +x.
 */

/** A point of the plan: [x, y] in meters, seen from above. */
export type Vec2 = [number, number];

/**
 * What an opening in a wall is. An arch is a doorless opening between two rooms: it stands on the
 * floor like a door, but nothing fills it, and its top may be round.
 */
export type OpeningKind = 'door' | 'window' | 'arch';
export const OPENING_KINDS: readonly OpeningKind[] = ['door', 'window', 'arch'];

/** Whether an opening of this kind stands on the floor (its bottom is the floor, 0). */
export const standsOnFloor = (kind: OpeningKind) => kind !== 'window';

/**
 * The shape of an opening's top: flat (a lintel), or round (a semicircular or segmental arch:
 * a circle's arc through both springing points and the crown). Only arches may be round.
 */
export type TopShape = 'flat' | 'round';
export const TOP_SHAPES: readonly TopShape[] = ['flat', 'round'];

/** What is being marked: a kind, and for an arch the shape of its top. A kind alone is flat-topped. */
export interface OpeningStyle {
  kind: OpeningKind;
  top?: TopShape;
}

const styleOf = (style: OpeningKind | OpeningStyle): OpeningStyle =>
  typeof style === 'string' ? { kind: style } : style;

/**
 * A door, window or arch in a wall: taken by aiming at two opposite corners of it on the wall's
 * plane. Positions run along wall `wall` (from its first corner towards the next), heights from
 * the floor.
 */
export interface Opening {
  kind: OpeningKind;
  /** Index of the wall: wall i runs from corner i to corner i + 1 (the last one back to the first). */
  wall: number;
  /** Where it starts and ends along the wall (meters from the wall's first corner). */
  fromM: number;
  toM: number;
  /** Its bottom and top above the floor (meters). A door's and an arch's bottom is the floor (0). */
  bottomM: number;
  /** Its highest point: for a round top, the crown. */
  topM: number;
  /** Arches only: `round` for a round top. Missing for a flat one, and on plans drawn before arches. */
  top?: TopShape;
  /**
   * A round top: how far the crown rises above the springing line (where the curve starts on each
   * side, at `topM − riseM`), meters. At most half the width: a semicircle.
   */
  riseM?: number;
}

/** A ceiling other than an ordinary one: a translucent roof over a covered patio. */
export type CeilingKind = 'translucent';

/** Reads a ceiling kind from untrusted data: anything else is an ordinary ceiling. */
export const parseCeilingKind = (v: unknown): CeilingKind | null => (v === 'translucent' ? v : null);

export interface FloorPlan {
  /** Corners in the order they were taken, round the room; the outline closes back to the first. */
  corners: Vec2[];
  /**
   * Floor to ceiling, meters, or null when it was not taken (or does not apply, outdoors). Under
   * a sloping ceiling, its highest point.
   */
  heightM: number | null;
  /**
   * A sloping ceiling: its height above each corner (meters, same order as `corners`). Missing
   * for a flat ceiling, and on plans drawn before sloping ceilings existed.
   */
  cornerHeightsM?: number[];
  /**
   * What covers the room: `translucent` for a roof that lets the light through (a covered patio
   * under polycarbonate or glass panels). Missing for an ordinary ceiling.
   */
  ceiling?: CeilingKind;
  /**
   * Columns standing in the room, apart from its outline (`plan-columns.ts`): each a footprint of
   * four corners in the plan's frame. Missing when there are none.
   */
  columns?: Column[];
  /** Doors and windows, in the order they were taken. */
  openings: Opening[];
  /** When it was drawn (epoch ms). */
  createdAt: number;
  /** Where the sizes come from: always the phone's AR tracking, so they are ESTIMATED. */
  source: 'arTracking';
  /**
   * Where the room sits on its floor, when it was traced in one walk with other rooms of the
   * floor (`floor-join.ts`). Missing for a room drawn on its own.
   */
  placement?: Placement;
}

/**
 * A room's place in its floor's plan: its own plan (first corner at the origin, first wall
 * along +x) turned by `angle` (radians, as `toPlan` turns: from x towards y) and moved by
 * (x, y) meters. `walk` names the floor's frame: the walk it was traced in, or the frame a
 * room traced on its own started; only rooms with the same one share a frame.
 */
export interface Placement {
  walk: string;
  x: number;
  y: number;
  angle: number;
  /**
   * Placed by hand at a door or arch it shares with `room`, already on the floor, rather than
   * traced in the walk. `thicknessM`: the wall between them, taped at the door frame (MEASURED);
   * missing when the user gave none, and the two rooms' walls are then drawn touching.
   */
  byDoor?: { room: string; thicknessM?: number };
  /** The room traced on its own that a floor with no walk started from: its frame is the floor's. */
  start?: true;
}

export const PLAN = {
  /** The thickest wall a user may give at a door frame (meters): an old stone wall. */
  maxWallThicknessM: 0.8,
  /** A surface counts as the floor only this far below the camera (meters): not a table or a bed. */
  minFloorDropM: 0.9,
  /** …and no further (a phone is not held this high). */
  maxFloorDropM: 2.2,
  /** The aim must point at least this far below level (degrees) to meet the floor… */
  minDownDeg: 8,
  /** …and meet it this close (horizontal meters): further away a small tilt moves the point a lot. */
  maxReachM: 6,
  /** A new corner this close to the last one is a double tap (meters). */
  minCornerGapM: 0.15,
  /** With three corners or more, aiming this close to the first one closes the outline (meters). */
  closeM: 0.3,
  /** Corners a plan needs to close. */
  minCorners: 3,
  /** Corners after which no more are taken: an outline this busy is a mistake. */
  maxCorners: 40,
  /** A ceiling height outside this range (meters) is a wrong aim, not a room. */
  minHeightM: 1.5,
  maxHeightM: 6,
  /** Under a sloping roof a corner may be much lower than a room (a knee wall), but not on the floor. */
  minCornerHeightM: 0.3,
  /**
   * Aiming at the top of a corner's vertical edge: the aim must pass this close to that edge,
   * seen from above (meters), or it is pointing at another corner or at a wall.
   */
  cornerTopMissM: 0.3,
  /** The point on a wall may lie this far past its ends (meters): corners are aimed at by hand. */
  wallMarginM: 0.3,
  /** An opening narrower or lower than this (meters) is two taps on one spot, not a door or window. */
  minOpeningM: 0.2,
  /** Openings after which no more are taken. */
  maxOpenings: 30,
  /**
   * A door or window may start or end at a corner of the room: an aim this close to the corner
   * shared with the next wall (meters along it) is taken as that corner of the opening's wall.
   */
  cornerSnapM: 0.4,
  /**
   * A corner hidden behind furniture is found from two aims at its vertical edge, from two
   * places: their directions, seen from above, must differ at least this much (degrees), or a
   * small error in the aim moves the crossing a lot.
   */
  minSightDeg: 12,
  /**
   * A corner from its two walls: two points on the foot of one wall closer than this (meters)
   * give its direction too loosely…
   */
  minWallSpanM: 0.3,
  /** …and two walls closer than this to parallel (degrees) cross too far off to be one corner. */
  minWallAngleDeg: 30,
  /** Turning faster than this (degrees per second) blurs the aim and makes the tracking lose itself. */
  maxTurnDps: 60,
  /** How long the turn speed is measured over (ms): shorter, the shake of a hand reads as a turn. */
  turnWindowMs: 300,
  /** The camera moving this far (meters) between two tracked frames this close in time (ms) is a jump. */
  jumpM: 0.3,
  jumpWithinMs: 250,
  /** Tracking lost this long (ms) may have shifted the outline: realigning it is suggested. */
  lostMs: 1000,
  /**
   * Realigning: the two corners aimed at again must lie as far apart as when they were marked,
   * within this much (meters), or this share of that distance when larger.
   */
  realignToleranceM: 0.25,
  realignToleranceShare: 0.1,
  /** A round top lower than this (meters) over its springing line is drawn flat. */
  minRiseM: 0.05,
  /** A round top is drawn as straight pieces, each turning at most this much (degrees). */
  archStepDeg: 10,
} as const;

const DEG = Math.PI / 180;

/**
 * The floor's height from a hit test below the aim (session meters), or null when the surface
 * hit is not low enough under the camera to be the floor.
 */
export function floorHeight(camera: Vec3, hit: Vec3 | null, cfg = PLAN): number | null {
  if (!hit) return null;
  const drop = camera[1] - hit[1];
  return drop >= cfg.minFloorDropM && drop <= cfg.maxFloorDropM ? hit[1] : null;
}

/** Where the aim meets the floor, and whether it can be used as a corner. */
export type FloorAim = { point: Vec3; usable: true } | { point: Vec3 | null; usable: false; reason: 'up' | 'far' };

/** Where a ray meets the floor's plane (`floorY`): `up` when it points too little down, `far` when too far. */
export function aimOnFloor(ray: ArRay, floorY: number, cfg = PLAN): FloorAim {
  const { origin: o, direction: d } = ray;
  const drop = o[1] - floorY;
  if (drop <= 0 || d[1] > -Math.sin(cfg.minDownDeg * DEG)) return { point: null, usable: false, reason: 'up' };
  const t = drop / -d[1];
  const point: Vec3 = [o[0] + t * d[0], floorY, o[2] + t * d[2]];
  if (Math.hypot(point[0] - o[0], point[2] - o[2]) > cfg.maxReachM) return { point, usable: false, reason: 'far' };
  return { point, usable: true };
}

/** Horizontal distance between two points (meters). */
export const flatDistance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** What a tap on "Add corner" would do with the aim at `point`. */
export type CornerAction = 'add' | 'close' | 'tooClose' | 'full';

export function cornerAction(corners: readonly Vec3[], point: Vec3, cfg = PLAN): CornerAction {
  if (corners.length >= cfg.minCorners && flatDistance(point, corners[0]) <= cfg.closeM) return 'close';
  if (corners.length >= cfg.maxCorners) return 'full';
  const last = corners.at(-1);
  if (last && flatDistance(point, last) < cfg.minCornerGapM) return 'tooClose';
  return 'add';
}

/**
 * A corner hidden behind furniture, from two sights: aims at the corner's vertical edge (where
 * the two walls meet, above the furniture) from two places a step or more apart. Seen from
 * above each sight is a line through the corner, so the corner is where they cross; how high
 * each aim was does not matter. `narrow` when the two directions are too alike to cross well,
 * `behind` when they cross behind either camera (two different edges were aimed at), `far` when
 * the crossing is further than a corner may be.
 */
export type SightCorner =
  { point: Vec3; usable: true } | { point: Vec3 | null; usable: false; reason: 'narrow' | 'behind' | 'far' };

export function cornerFromSights(first: ArRay, second: ArRay, floorY: number, cfg = PLAN): SightCorner {
  const flat = (r: ArRay) => {
    const n = Math.hypot(r.direction[0], r.direction[2]);
    return n < 1e-6 ? null : [r.direction[0] / n, r.direction[2] / n];
  };
  const [d1, d2] = [flat(first), flat(second)];
  if (!d1 || !d2) return { point: null, usable: false, reason: 'narrow' };
  const cross = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(cross) < Math.sin(cfg.minSightDeg * DEG)) return { point: null, usable: false, reason: 'narrow' };
  // o1 + t1·d1 = o2 + t2·d2, seen from above.
  const rx = second.origin[0] - first.origin[0];
  const rz = second.origin[2] - first.origin[2];
  const t1 = (rx * d2[1] - rz * d2[0]) / cross;
  const t2 = (rx * d1[1] - rz * d1[0]) / cross;
  if (t1 <= 0 || t2 <= 0) return { point: null, usable: false, reason: 'behind' };
  const point: Vec3 = [first.origin[0] + t1 * d1[0], floorY, first.origin[2] + t1 * d1[1]];
  if (t2 > cfg.maxReachM) return { point, usable: false, reason: 'far' };
  return { point, usable: true };
}

/**
 * A corner whose whole edge is hidden (a wardrobe up to the ceiling) from its two walls: points
 * aimed at the foot of each wall where it shows, clear of the furniture, give each wall's line on
 * the floor, and the corner is where the two lines meet. The wall leading to the corner may use
 * the corner before it as one of its two points. `short` when a wall's two points are too close
 * to give its direction, `narrow` when the two walls are nearly parallel (the same wall, or one
 * across the room), `far` when they meet further than a corner may be.
 */
export type WallsCorner =
  { point: Vec3; usable: true } | { point: Vec3 | null; usable: false; reason: 'short' | 'narrow' | 'far' };

export function cornerFromWalls(
  coming: readonly [Vec3, Vec3],
  next: readonly [Vec3, Vec3],
  floorY: number,
  cfg = PLAN,
): WallsCorner {
  const line = ([p, q]: readonly [Vec3, Vec3]) => {
    const [dx, dz] = [q[0] - p[0], q[2] - p[2]];
    const n = Math.hypot(dx, dz);
    return n < cfg.minWallSpanM ? null : { p, d: [dx / n, dz / n] as const };
  };
  const [a, b] = [line(coming), line(next)];
  if (!a || !b) return { point: null, usable: false, reason: 'short' };
  const cross = a.d[0] * b.d[1] - a.d[1] * b.d[0];
  if (Math.abs(cross) < Math.sin(cfg.minWallAngleDeg * DEG)) return { point: null, usable: false, reason: 'narrow' };
  // a.p + s·a.d = b.p + u·b.d, seen from above.
  const [rx, rz] = [b.p[0] - a.p[0], b.p[2] - a.p[2]];
  const s = (rx * b.d[1] - rz * b.d[0]) / cross;
  const point: Vec3 = [a.p[0] + s * a.d[0], floorY, a.p[2] + s * a.d[1]];
  // A corner is near the walls it was taken from: no further from the next wall's points than reach.
  const reach = Math.min(...next.map((q) => Math.hypot(point[0] - q[0], point[2] - q[2])));
  if (reach > cfg.maxReachM) return { point, usable: false, reason: 'far' };
  return { point, usable: true };
}

/**
 * Which point a corner from its walls asks for next: on the wall leading to it (`coming`), one
 * point when the corner before it is known and two otherwise, then two on the next wall. `last`
 * when this point gives the corner.
 */
export function wallPickStep(
  hasPrevious: boolean,
  picks: number,
): { wall: 'coming' | 'next'; again: boolean; last: boolean } {
  const coming = hasPrevious ? 1 : 2;
  if (picks < coming) return { wall: 'coming', again: picks > 0, last: false };
  return { wall: 'next', again: picks > coming, last: picks === coming + 1 };
}

/** A turn about the vertical and a shift (session space), moving an outline back onto the room. */
export interface Realignment {
  cos: number;
  sin: number;
  dx: number;
  dz: number;
}

/**
 * The move that puts two corners marked earlier (`marked`) onto where the user aims at them now
 * (`aimed`), after the tracking lost itself or a new AR session began: turning about the vertical
 * and shifting, never stretching. Null when the two aims are not about as far apart as the two
 * corners are: they cannot be the same two corners.
 */
export function realignment(
  marked: readonly [Vec3, Vec3],
  aimed: readonly [Vec3, Vec3],
  cfg = PLAN,
): Realignment | null {
  const [m0, m1] = marked;
  const [a0, a1] = aimed;
  const was = flatDistance(m0, m1);
  const now = flatDistance(a0, a1);
  if (was < cfg.minCornerGapM || now < cfg.minCornerGapM) return null;
  if (Math.abs(now - was) > Math.max(cfg.realignToleranceM, cfg.realignToleranceShare * was)) return null;
  const turn = Math.atan2(a1[2] - a0[2], a1[0] - a0[0]) - Math.atan2(m1[2] - m0[2], m1[0] - m0[0]);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  // The middle of the marked pair goes to the middle of the aimed pair.
  const [mx, mz] = [(m0[0] + m1[0]) / 2, (m0[2] + m1[2]) / 2];
  const [ax, az] = [(a0[0] + a1[0]) / 2, (a0[2] + a1[2]) / 2];
  return { cos, sin, dx: ax - (mx * cos - mz * sin), dz: az - (mx * sin + mz * cos) };
}

/** Points moved by a realignment, on the floor at `floorY`. */
export function realign(points: readonly Vec3[], r: Realignment, floorY: number): Vec3[] {
  return points.map(([x, , z]): Vec3 => [x * r.cos - z * r.sin + r.dx, floorY, x * r.sin + z * r.cos + r.dz]);
}

/** A tracked camera pose and its time (ms). */
export interface TrackedPose {
  place: ArPlace;
  time: number;
}

/** Whether the tracking jumped between two tracked frames: the camera moved further than a hand can. */
export function trackingJumped(previous: TrackedPose, now: TrackedPose, cfg = PLAN): boolean {
  if (now.time - previous.time > cfg.jumpWithinMs) return false;
  const [a, b] = [cameraCenter(previous.place), cameraCenter(now.place)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > cfg.jumpM;
}

/**
 * The ceiling height where a ray meets the walls of a closed outline (`corners`, session space,
 * on the floor at `floorY`): the wall met nearest along the ray, and the height of that point
 * above the floor. Null when the ray meets no wall (it points away from all of them).
 */
export function aimOnWalls(ray: ArRay, corners: readonly Vec3[], floorY: number, cfg = PLAN): WallAim | null {
  const { origin: o, direction: d } = ray;
  const flat = Math.hypot(d[0], d[2]);
  if (flat < 1e-6) return null;
  let best: (WallAim & { t: number }) | null = null;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    const ex = b[0] - a[0];
    const ez = b[2] - a[2];
    const length = Math.hypot(ex, ez);
    if (length < 1e-6) continue;
    // o + t·d = a + s·e in the floor's plane (x, z): Cramer's rule.
    const den = d[0] * -ez - d[2] * -ex;
    if (Math.abs(den) < 1e-9) continue;
    const rx = a[0] - o[0];
    const rz = a[2] - o[2];
    const t = (rx * -ez - rz * -ex) / den;
    const s = (d[0] * rz - d[2] * rx) / den;
    const margin = cfg.wallMarginM / length;
    if (t <= 0 || s < -margin || s > 1 + margin) continue;
    if (best && t >= best.t) continue;
    const point: Vec3 = [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];
    best = { heightM: point[1] - floorY, wall: i, alongM: Math.max(0, Math.min(1, s)) * length, point, t };
  }
  if (!best) return null;
  return { heightM: best.heightM, wall: best.wall, alongM: best.alongM, point: best.point };
}

/** Where the aim meets a wall of the outline. */
export interface WallAim {
  /** Height of that point above the floor (meters). */
  heightM: number;
  /** Which wall (wall i runs from corner i to the next). */
  wall: number;
  /** How far along the wall from its first corner (meters, kept within the wall). */
  alongM: number;
  /** The point in session space. */
  point: Vec3;
}

/** What a tap would do while taking a door or window, given its first corner (if taken) and the aim. */
export type OpeningAction = 'start' | 'finish' | 'otherWall' | 'tooSmall' | 'full';

export function openingAction(
  first: WallAim | null,
  aim: WallAim,
  corners: readonly Vec3[],
  style: OpeningKind | OpeningStyle,
  taken: number,
  cfg = PLAN,
): OpeningAction {
  if (!first) return taken >= cfg.maxOpenings ? 'full' : 'start';
  const opening = openingBetween(first, aim, corners, style, cfg);
  if (!opening) return 'otherWall';
  const tall = opening.topM - opening.bottomM;
  return opening.toM - opening.fromM < cfg.minOpeningM || tall < cfg.minOpeningM ? 'tooSmall' : 'finish';
}

/**
 * The two corners of a door or window on one wall, from its first corner and the aim at the
 * second. They are on the same wall, or on two walls that meet at a corner of the room with one
 * of them within `cornerSnapM` of it: an opening that starts or ends at the corner, where the aim
 * easily lands on the next wall. That one is then taken at the corner, on the other's wall. Null
 * when they cannot be on one wall.
 */
export function onOneWall(
  first: WallAim,
  aim: WallAim,
  corners: readonly Vec3[],
  cfg = PLAN,
): [WallAim, WallAim] | null {
  if (first.wall === aim.wall) return [first, aim];
  const n = corners.length;
  // The wall that ends at the corner they share, and the one that starts there.
  let ending: number;
  if ((first.wall + 1) % n === aim.wall) ending = first.wall;
  else if ((aim.wall + 1) % n === first.wall) ending = aim.wall;
  else return null;
  const shared = corners[(ending + 1) % n];
  const length = (w: number) => {
    const [a, b] = [corners[w], corners[(w + 1) % n]];
    return Math.hypot(b[0] - a[0], b[2] - a[2]);
  };
  const fromCorner = (w: WallAim) => (w.wall === ending ? length(ending) - w.alongM : w.alongM);
  const onto = (w: WallAim, wall: number): WallAim => ({
    heightM: w.heightM,
    wall,
    alongM: wall === ending ? length(ending) : 0,
    point: [shared[0], shared[1] + w.heightM, shared[2]],
  });
  const [toFirst, toAim] = [fromCorner(first), fromCorner(aim)];
  if (toAim <= cfg.cornerSnapM && toAim <= toFirst) return [first, onto(aim, first.wall)];
  if (toFirst <= cfg.cornerSnapM) return [onto(first, aim.wall), aim];
  return null;
}

/**
 * The opening between its first corner and the aim at the second (`onOneWall`), or null.
 * `ceilingAt`, when known, gives the ceiling's height over a point of a wall: a round top that
 * would rise past it is kept under it (`topUnder`).
 */
export function openingBetween(
  first: WallAim,
  aim: WallAim,
  corners: readonly Vec3[],
  style: OpeningKind | OpeningStyle,
  cfg = PLAN,
  ceilingAt?: (wall: number, alongM: number) => number | null,
): Opening | null {
  const pair = onOneWall(first, aim, corners, cfg);
  if (!pair) return null;
  const [a, b] = pair;
  const ceilings = ceilingAt ? [ceilingAt(a.wall, a.alongM), ceilingAt(a.wall, b.alongM)] : [];
  const ceilingM = ceilings.length && ceilings.every((c) => c != null) ? Math.min(...(ceilings as number[])) : null;
  return openingFrom(a, b, style, ceilingM, cfg);
}

/**
 * The opening between two opposite corners aimed at on the same wall, rounded to the millimeter.
 *
 * A round-topped arch is taken the same way, by two aims: one at the foot of one side, one at the
 * springing point of the other (where its curve starts). The curve's rise is not aimed at: it is
 * taken as a semicircle (half the width), the commonest arch, and like every size of a plan it is
 * ESTIMATED. A third aim at the crown would also give segmental arches their own rise, at the cost
 * of one more step for every arch; the semicircle keeps arches as quick to mark as doors. Under a
 * ceiling too low for a semicircle (`ceilingM`), the curve keeps its springing line and is lowered
 * to a segmental arch whose crown meets the ceiling.
 */
export function openingFrom(
  a: WallAim,
  b: WallAim,
  style: OpeningKind | OpeningStyle,
  ceilingM: number | null = null,
  cfg = PLAN,
): Opening {
  const { kind, top: shape } = styleOf(style);
  const high = Math.max(a.heightM, b.heightM, 0);
  // A door or an arch stands on the floor: its bottom is the floor, whatever the aim at its foot gave.
  const bottom = standsOnFloor(kind) ? 0 : Math.max(0, Math.min(a.heightM, b.heightM));
  const fromM = round3(Math.min(a.alongM, b.alongM));
  const toM = round3(Math.max(a.alongM, b.alongM));
  const opening: Opening = { kind, wall: a.wall, fromM, toM, bottomM: round3(bottom), topM: round3(high) };
  if (kind !== 'arch' || shape !== 'round') return opening;
  // The aim at the far side is its springing point: the semicircle rises half the width above it.
  const rise = (toM - fromM) / 2;
  const fitted = ceilingM == null ? { top: high + rise, rise } : topUnder(high + rise, rise, ceilingM, cfg);
  if (fitted.rise == null || fitted.rise < cfg.minRiseM) {
    return { ...opening, topM: round3(Math.min(fitted.top, high)) };
  }
  return { ...opening, topM: round3(fitted.top), top: 'round', riseM: round3(fitted.rise) };
}

/**
 * An opening's top kept under the ceiling over it (meters above the floor): a flat top is cut at
 * the ceiling; a round one keeps its springing line (`top − rise`) and loses rise, its crown at the
 * ceiling (a segmental arch). When too little rise is left (`minRiseM`), the top is flat at the
 * ceiling, or at the springing line if that is lower. `rise` is missing for a flat top.
 */
export function topUnder(
  top: number,
  rise: number | undefined,
  ceilingM: number,
  cfg = PLAN,
): { top: number; rise?: number } {
  if (top <= ceilingM) return rise == null ? { top } : { top, rise };
  if (rise == null) return { top: ceilingM };
  const spring = top - rise;
  const left = ceilingM - spring;
  return left >= cfg.minRiseM ? { top: ceilingM, rise: left } : { top: Math.min(ceilingM, spring) };
}

/**
 * The outline of an opening on its wall: points `[along, height]` (meters along the wall from its
 * first corner, and above the floor), counter-clockwise with along to the right and height up,
 * starting at the bottom of its near side. Four corners for a flat top; for a round one, the
 * curve from the far springing point over the crown to the near one, in steps of `archStepDeg`.
 */
export function openingShape(
  opening: Pick<Opening, 'fromM' | 'toM' | 'bottomM' | 'topM' | 'riseM'>,
  cfg = PLAN,
): [number, number][] {
  const { fromM: f, toM: t, bottomM: lo, topM: hi } = opening;
  const rise = opening.riseM ?? 0;
  if (rise < cfg.minRiseM || t - f <= 0) {
    return [
      [f, lo],
      [t, lo],
      [t, hi],
      [f, hi],
    ];
  }
  return [[f, lo], [t, lo], ...archCurve(f, t, hi - rise, rise, cfg)];
}

/**
 * A round top from its far springing point `[to, spring]` over the crown to its near one
 * `[from, spring]`: the arc of the circle through both and the crown, `rise` above them at the
 * middle. A rise of half the width is a semicircle; a lower one, a segmental arch.
 */
export function archCurve(from: number, to: number, spring: number, rise: number, cfg = PLAN): [number, number][] {
  const half = (to - from) / 2;
  const r = Math.min(rise, half);
  // The circle through both springing points and the crown: radius and center height.
  const radius = (half * half + r * r) / (2 * r);
  const centerY = spring + r - radius;
  const middle = (from + to) / 2;
  const sweep = Math.asin(Math.min(1, half / radius));
  // A semicircle is exactly 18 steps of 10°: the small allowance keeps rounding from adding one.
  const steps = Math.max(2, Math.ceil((2 * sweep) / (cfg.archStepDeg * DEG) - 1e-9));
  const points: [number, number][] = [];
  for (let k = 0; k <= steps; k++) {
    // From the far side (+sweep, measured from straight up) to the near one (−sweep).
    const angle = sweep - (2 * sweep * k) / steps;
    points.push([middle + radius * Math.sin(angle), centerY + radius * Math.cos(angle)]);
  }
  // Exactly on the springing points, whatever the rounding.
  points[0] = [to, spring];
  points[steps] = [from, spring];
  return points;
}

/** Where the aim passes a corner's vertical edge: the height there, and how far off it passes. */
export interface CornerTop {
  /** Height above the floor where the aim comes closest to the edge (meters). */
  heightM: number;
  /** How far from the edge the aim passes there, seen from above (meters). */
  missM: number;
  /** Close enough to the edge, and a plausible height for a corner of a sloping ceiling. */
  usable: boolean;
}

/**
 * The height of a sloping ceiling over a corner, from an aim at the top of the corner's vertical
 * edge: the point of the ray closest to the vertical line through the corner, seen from above
 * (the same step as `cornerFromSights`, with the edge known). Null when the aim points away from
 * the corner or straight up or down.
 */
export function aimAtCornerTop(ray: ArRay, corner: Vec3, floorY: number, cfg = PLAN): CornerTop | null {
  const { origin: o, direction: d } = ray;
  const flat = d[0] * d[0] + d[2] * d[2];
  if (flat < 1e-9) return null;
  const t = ((corner[0] - o[0]) * d[0] + (corner[2] - o[2]) * d[2]) / flat;
  if (t <= 0) return null;
  const missM = Math.hypot(o[0] + t * d[0] - corner[0], o[2] + t * d[2] - corner[2]);
  const heightM = o[1] + t * d[1] - floorY;
  const usable = missM <= cfg.cornerTopMissM && heightM >= cfg.minCornerHeightM && heightM <= cfg.maxHeightM;
  return { heightM, missM, usable };
}

/**
 * The ceiling's height above a point of a wall (meters): under a sloping ceiling, straight
 * between the heights over the wall's two corners; else the room's height.
 */
export function heightAlongWall(
  plan: Pick<FloorPlan, 'corners' | 'heightM' | 'cornerHeightsM'>,
  wall: number,
  alongM: number,
) {
  const heights = plan.cornerHeightsM;
  if (!heights) return plan.heightM;
  const n = plan.corners.length;
  const length = wallLengths(plan.corners)[wall] || 1;
  const k = Math.max(0, Math.min(1, alongM / length));
  return heights[wall] + k * (heights[(wall + 1) % n] - heights[wall]);
}

/** Whether a ceiling height is plausible for a room. */
export const heightUsable = (heightM: number, cfg = PLAN) => heightM >= cfg.minHeightM && heightM <= cfg.maxHeightM;

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The plan of the corners taken in a session (meters, session space): moved so the first corner
 * is at the origin and turned so the first wall runs along +x, rounded to the millimeter. The
 * session's space is not kept: the next session's has another origin.
 */
export function toPlan(
  corners: readonly Vec3[],
  heightM: number | null,
  openings: readonly Opening[] = [],
  now = Date.now(),
  cornerHeightsM: readonly number[] | null = null,
  ceiling: CeilingKind | null = null,
  columns: readonly (readonly Vec3[])[] = [],
): FloorPlan {
  if (corners.length < PLAN.minCorners) throw new Error('A plan needs at least three corners');
  const [x0, , z0] = corners[0];
  const angle = Math.atan2(corners[1][2] - z0, corners[1][0] - x0);
  const [c, s] = [Math.cos(-angle), Math.sin(-angle)];
  const flat = ([x, , z]: Vec3): Vec2 => {
    const [dx, dz] = [x - x0, z - z0];
    return [round3(dx * c - dz * s), round3(dx * s + dz * c)];
  };
  return {
    corners: corners.map(flat),
    ...(columns.length ? { columns: columns.map((column) => ({ corners: column.map(flat) })) } : {}),
    heightM: heightM == null ? null : round3(heightM),
    ...(cornerHeightsM && cornerHeightsM.length === corners.length
      ? { cornerHeightsM: cornerHeightsM.map(round3) }
      : {}),
    ...(ceiling ? { ceiling } : {}),
    // Openings are kept along their walls, which turning the plan does not change.
    openings: openings.map((o) => ({ ...o })),
    createdAt: now,
    source: 'arTracking',
  };
}

/**
 * The outline of an opening on its wall in session space (`openingShape`: bottom from, bottom to,
 * up the far side, over the top and back), for drawing it over the camera while the plan is being
 * drawn. A closed loop: the last point joins the first.
 */
export function openingOutline(corners: readonly Vec3[], floorY: number, opening: Opening): Vec3[] {
  const a = corners[opening.wall];
  const b = corners[(opening.wall + 1) % corners.length];
  const length = flatDistance(a, b) || 1;
  return openingShape(opening).map(([m, h]): Vec3 => {
    const k = m / length;
    return [a[0] + k * (b[0] - a[0]), floorY + h, a[2] + k * (b[2] - a[2])];
  });
}

/** Where an opening lies on the plan: its two ends on its wall's line (meters, plan coordinates). */
export function openingEnds(corners: readonly Vec2[], opening: Opening): [Vec2, Vec2] {
  const a = corners[opening.wall];
  const b = corners[(opening.wall + 1) % corners.length];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const at = (m: number): Vec2 => {
    const k = Math.max(0, Math.min(length, m)) / length;
    return [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])];
  };
  return [at(opening.fromM), at(opening.toM)];
}

/** Lengths of the walls (meters): wall i runs from corner i to the next, the last back to the first. */
export function wallLengths(corners: readonly Vec2[]): number[] {
  return corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length];
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
}

/** Signed area (shoelace, square meters): positive when the corners run clockwise on the page. */
export function signedArea(corners: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < corners.length; i++) {
    const [a, b] = [corners[i], corners[(i + 1) % corners.length]];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

/**
 * Length and width of the plan (meters): its extent along its longest wall and across it. For a
 * rectangular room these are the tape's length and width; for an L-shaped one, its outer box.
 */
export function planExtent(corners: readonly Vec2[]): { lengthM: number; widthM: number } {
  const walls = wallLengths(corners);
  const longest = walls.indexOf(Math.max(...walls));
  const [a, b] = [corners[longest], corners[(longest + 1) % corners.length]];
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const along = corners.map(([x, y]) => x * c + y * s);
  const across = corners.map(([x, y]) => -x * s + y * c);
  const span = (v: number[]) => Math.max(...v) - Math.min(...v);
  const [u, v] = [span(along), span(across)];
  return { lengthM: Math.max(u, v), widthM: Math.min(u, v) };
}

/** Everything a plan says, in centimeters and square meters, for the screen. All ESTIMATED. */
export interface PlanFacts {
  wallsCm: number[];
  perimeterCm: number;
  /** The floor's area inside the walls, less the columns standing on it (m²). */
  areaM2: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number | null;
  /** A sloping ceiling: its lowest and highest corner (centimeters); null for a flat one. */
  heightRangeCm: [number, number] | null;
  /** Whether a translucent roof covers it. */
  translucentRoof: boolean;
  /** Each column's two sides, centimeters. */
  columnsCm: [number, number][];
  /** Walls that cross each other: the outline was not taken in order round the room. */
  crossed: boolean;
  doors: number;
  windows: number;
  arches: number;
}

export function planFacts(plan: FloorPlan): PlanFacts {
  const walls = wallLengths(plan.corners);
  const extent = planExtent(plan.corners);
  return {
    wallsCm: walls.map((m) => Math.round(m * 100)),
    perimeterCm: Math.round(walls.reduce((a, b) => a + b, 0) * 100),
    areaM2:
      Math.round(
        (Math.abs(signedArea(plan.corners)) -
          (plan.columns ?? []).reduce((sum, c) => sum + Math.abs(signedArea(c.corners)), 0)) *
          100,
      ) / 100,
    lengthCm: Math.round(extent.lengthM * 100),
    widthCm: Math.round(extent.widthM * 100),
    heightCm: plan.heightM == null ? null : Math.round(plan.heightM * 100),
    heightRangeCm: plan.cornerHeightsM
      ? [Math.round(Math.min(...plan.cornerHeightsM) * 100), Math.round(Math.max(...plan.cornerHeightsM) * 100)]
      : null,
    translucentRoof: plan.ceiling === 'translucent',
    columnsCm: (plan.columns ?? []).map((column) => {
      const [a, b] = columnSides(column);
      return [Math.round(a * 100), Math.round(b * 100)];
    }),
    crossed: selfCrossing(plan.corners),
    doors: plan.openings.filter((o) => o.kind === 'door').length,
    windows: plan.openings.filter((o) => o.kind === 'window').length,
    arches: plan.openings.filter((o) => o.kind === 'arch').length,
  };
}

/** Whether two walls that do not share a corner cross. */
export function selfCrossing(corners: readonly Vec2[]): boolean {
  const n = corners.length;
  const side = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // the last wall shares the first corner
      const [a, b] = [corners[i], corners[(i + 1) % n]];
      const [c, d] = [corners[j], corners[(j + 1) % n]];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A plan read back from storage or from another device (the synced library): null unless it is
 * well formed, so a damaged record can never break a screen.
 */
export function parsePlan(value: unknown): FloorPlan | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.corners) || v.corners.length < PLAN.minCorners || v.corners.length > PLAN.maxCorners) {
    return null;
  }
  const corners: Vec2[] = [];
  for (const c of v.corners) {
    if (!Array.isArray(c) || c.length !== 2 || !isNumber(c[0]) || !isNumber(c[1])) return null;
    if (Math.abs(c[0]) > 1000 || Math.abs(c[1]) > 1000) return null;
    corners.push([c[0], c[1]]);
  }
  const heightM = isNumber(v.heightM) && v.heightM > 0 ? v.heightM : null;
  const cornerHeightsM = parseCornerHeights(v.cornerHeightsM, corners.length);
  const ceiling = parseCeilingKind(v.ceiling);
  const columns = parseColumns(v.columns);
  const placement = parsePlacement(v.placement);
  if (!isNumber(v.createdAt) || v.source !== 'arTracking') return null;
  // Plans drawn before openings existed have none; a damaged opening is dropped, not the plan.
  const openings = (Array.isArray(v.openings) ? v.openings : []).flatMap((o) => {
    const opening = parseOpening(o, corners.length);
    return opening ? [opening] : [];
  });
  return {
    corners,
    heightM,
    ...(cornerHeightsM ? { cornerHeightsM } : {}),
    ...(ceiling ? { ceiling } : {}),
    ...(columns.length ? { columns } : {}),
    openings: openings.slice(0, PLAN.maxOpenings),
    createdAt: v.createdAt,
    source: 'arTracking',
    ...(placement ? { placement } : {}),
  };
}

/** A room's place on its floor read back, or null (drawn on its own) when missing or damaged. */
function parsePlacement(value: unknown): Placement | null {
  if (typeof value !== 'object' || value === null) return null;
  const p = value as Record<string, unknown>;
  if (typeof p.walk !== 'string' || !p.walk || p.walk.length > 64) return null;
  if (![p.x, p.y].every((v) => isNumber(v) && Math.abs(v) <= 1000)) return null;
  if (!isNumber(p.angle) || Math.abs(p.angle) > 2 * Math.PI) return null;
  const placement: Placement = { walk: p.walk, x: p.x as number, y: p.y as number, angle: p.angle };
  const byDoor = parseByDoor(p.byDoor);
  if (byDoor) placement.byDoor = byDoor;
  if (p.start === true) placement.start = true;
  return placement;
}

/** How a room was placed by a door, read back; a damaged one is dropped, keeping the placement. */
function parseByDoor(value: unknown): Placement['byDoor'] | null {
  if (typeof value !== 'object' || value === null) return null;
  const d = value as Record<string, unknown>;
  if (typeof d.room !== 'string' || !d.room || d.room.length > 64) return null;
  const thick = isNumber(d.thicknessM) && d.thicknessM > 0 && d.thicknessM <= PLAN.maxWallThicknessM;
  return thick ? { room: d.room, thicknessM: d.thicknessM as number } : { room: d.room };
}

/**
 * A sloping ceiling's corner heights read back: one plausible height per corner, or null (a flat
 * ceiling) when missing or damaged. Shared with the walk's trace (`room-trace.ts`).
 */
export function parseCornerHeights(value: unknown, corners: number): number[] | null {
  if (!Array.isArray(value) || value.length !== corners) return null;
  return value.every((h) => isNumber(h) && h > 0 && h <= PLAN.maxHeightM) ? (value as number[]) : null;
}

/**
 * An opening read back from storage (a plan, or a walk's trace in `room-trace.ts`): null unless
 * well formed, on one of `walls` walls, every size under `maxM` meters. A round top is kept only
 * on an arch, with a rise of at most half its width and its height; else the top is flat, so a
 * damaged round top never drops the opening.
 */
export function parseOpening(value: unknown, walls: number, maxM = 1000): Opening | null {
  if (typeof value !== 'object' || value === null) return null;
  const o = value as Record<string, unknown>;
  if (!OPENING_KINDS.includes(o.kind as OpeningKind)) return null;
  if (!Number.isInteger(o.wall) || (o.wall as number) < 0 || (o.wall as number) >= walls) return null;
  const sizes = [o.fromM, o.toM, o.bottomM, o.topM];
  if (!sizes.every((s) => isNumber(s) && s >= 0 && s < maxM)) return null;
  const [fromM, toM, bottomM, topM] = sizes as number[];
  if (toM < fromM || topM < bottomM) return null;
  const opening: Opening = { kind: o.kind as OpeningKind, wall: o.wall as number, fromM, toM, bottomM, topM };
  const rise = o.riseM;
  // Sizes are kept to the millimeter, so a semicircle's rise may be up to a millimeter over half the width.
  const round =
    opening.kind === 'arch' &&
    o.top === 'round' &&
    isNumber(rise) &&
    rise >= PLAN.minRiseM &&
    rise <= (toM - fromM) / 2 + 0.001 &&
    rise <= topM - bottomM;
  return round ? { ...opening, top: 'round', riseM: rise } : opening;
}

/**
 * Where a wall of the outline shows on screen: the segment between two session-space points,
 * cut where it passes behind the camera, as shares of the view (`x` right, `y` down). Null when
 * all of it is behind the camera.
 */
export function segmentOnScreen(
  place: ArPlace,
  a: Vec3,
  b: Vec3,
): [{ x: number; y: number }, { x: number; y: number }] | null {
  const near = 0.05;
  const depth = (p: Vec3) => {
    const m = place.view;
    const c = cameraCenter(place);
    // Distance in front of the camera: along −Z of its frame.
    return -((p[0] - c[0]) * m[8] + (p[1] - c[1]) * m[9] + (p[2] - c[2]) * m[10]);
  };
  let [p, q] = [a, b];
  const [dp, dq] = [depth(p), depth(q)];
  if (dp < near && dq < near) return null;
  const cut = (from: Vec3, to: Vec3, df: number, dt: number): Vec3 => {
    const k = (near - df) / (dt - df);
    return [from[0] + k * (to[0] - from[0]), from[1] + k * (to[1] - from[1]), from[2] + k * (to[2] - from[2])];
  };
  if (dp < near) p = cut(p, q, dp, dq);
  else if (dq < near) q = cut(q, p, dq, dp);
  const pa = screenPoint(place, p);
  const pb = screenPoint(place, q);
  return pa && pb ? [pa, pb] : null;
}

/** Where a point in front of the camera shows on screen (shares of the view), or null behind it. */
export function screenPoint(place: ArPlace, point: Vec3): { x: number; y: number } | null {
  const { view: m, projection: p } = place;
  const d: Vec3 = [point[0] - m[12], point[1] - m[13], point[2] - m[14]];
  const x = d[0] * m[0] + d[1] * m[1] + d[2] * m[2];
  const y = d[0] * m[4] + d[1] * m[5] + d[2] * m[6];
  const z = d[0] * m[8] + d[1] * m[9] + d[2] * m[10];
  if (z >= -1e-6) return null;
  return { x: (1 + ((p[0] * x) / -z - p[8])) / 2, y: (1 - ((p[5] * y) / -z - p[9])) / 2 };
}

/**
 * The steps of drawing a plan: find the floor, take the corners round the room, the ceiling
 * height (rooms only; it may be skipped), then doors and windows (optional).
 */
export type PlanPhase = 'floor' | 'corners' | 'columns' | 'height' | 'openings';

export interface PlanGuideInput {
  phase: PlanPhase;
  /** Whether the tracking knows where the phone is right now. */
  tracking: boolean;
  corners: number;
  /** Corners: where the aim meets the floor and what a tap would do; null before the floor is known. */
  aim: FloorAim | null;
  action: CornerAction | null;
  /** Height: the height the aim gives on a wall, or null when it meets none. */
  heightM: number | null;
  /**
   * Height of a sloping ceiling: the top of a corner being aimed at, and where the aim passes it
   * (null when it points away). Missing for a flat ceiling.
   */
  cornerTop?: { aim: CornerTop | null } | null;
  /** Openings: what a tap would do with the aim on a wall, or null when it meets none. */
  opening: OpeningAction | null;
  /** Openings: what is being marked (a door when missing); an arch is aimed at from its foot. */
  style?: OpeningStyle;
  /** How fast the phone is turning (degrees per second); unknown is 0. */
  turnDps?: number;
  /**
   * Corners: a hidden corner being taken from two sights (`cornerFromSights`); `action` is then
   * what a tap would do with the crossing.
   */
  sight?: SightStep | null;
  /**
   * Corners: a corner taken from its two walls (`cornerFromWalls`): the point asked for next,
   * whether the aim is too close to the point before it on the same wall, and, on the last point,
   * the corner the aim gives (`action` is then what a tap would do with it).
   */
  walls?: { step: ReturnType<typeof wallPickStep>; tooClose: boolean; corner: WallsCorner | null } | null;
  /** Realigning the outline: which marked corner to aim at, 0 for the last one and 1 for the one before. */
  realign?: 0 | 1 | null;
  /** Corners: the aim is near a corner found from the walls (`wall-finder.ts`), which a tap takes. */
  found?: boolean;
  /**
   * Columns: the corners of the column being taken tapped so far, and what they give (null with
   * none yet; `plan-columns.ts`).
   */
  column?: { taps: number; shape: ColumnShape | null; full: boolean } | null;
}

/** Where a hidden corner is at: its first sight still to take, or the second with the crossing it gives. */
export type SightStep = { step: 'first' } | { step: 'second'; corner: SightCorner };

export interface PlanGuide {
  message: MessageKey;
  /** Whether the main button (add a corner, close, set the height, mark a door or window) works now. */
  canTap: boolean;
  /** A tap would close the outline. */
  closes: boolean;
}

/** What the screen says and whether its main button works, from the step the user is at and the aim. */
export function planGuide(input: PlanGuideInput): PlanGuide {
  const none = { canTap: false, closes: false };
  if (!input.tracking) return { ...none, message: 'plan.guide.tracking' };
  if ((input.turnDps ?? 0) > PLAN.maxTurnDps) return { ...none, message: 'plan.guide.slower' };
  if (input.phase === 'floor') return { ...none, message: 'plan.guide.floor' };
  if (input.realign != null) {
    const aim = input.aim;
    if (!aim || !aim.usable) return { ...none, message: aim?.reason === 'far' ? 'plan.guide.far' : 'plan.guide.down' };
    return {
      ...none,
      message: input.realign === 0 ? 'plan.guide.realignLast' : 'plan.guide.realignBefore',
      canTap: true,
    };
  }
  if (input.phase === 'columns') {
    const column = input.column ?? { taps: 0, shape: null, full: false };
    const aim = input.aim;
    const canAim = !!aim?.usable && column.taps < 3 && !column.full;
    if (column.full) return { ...none, message: 'plan.guide.full' };
    if (column.taps === 0) {
      if (!aim || !aim.usable) {
        return { ...none, message: aim?.reason === 'far' ? 'plan.guide.far' : 'plan.guide.columnStart' };
      }
      return { ...none, message: 'plan.guide.columnStart', canTap: true };
    }
    const shape = column.shape;
    if (shape && !shape.ok) {
      const reason: MessageKey =
        shape.reason === 'far'
          ? 'plan.guide.columnFar'
          : shape.reason === 'angle'
            ? 'plan.guide.columnAngle'
            : shape.reason === 'big'
              ? 'plan.guide.columnBig'
              : 'plan.guide.columnSmall';
      return { ...none, message: reason, canTap: canAim };
    }
    return { ...none, message: column.taps < 3 ? 'plan.guide.columnMore' : 'plan.guide.columnDone', canTap: canAim };
  }
  if (input.phase === 'height' && input.cornerTop) {
    return input.cornerTop.aim?.usable
      ? { ...none, message: 'plan.guide.slopeMark', canTap: true }
      : { ...none, message: 'plan.guide.slopeAim' };
  }
  if (input.phase === 'height') {
    if (input.heightM == null) return { ...none, message: 'plan.guide.noWall' };
    if (!heightUsable(input.heightM)) return { ...none, message: 'plan.guide.ceilingEdge' };
    return { ...none, message: 'plan.guide.height', canTap: true };
  }
  if (input.phase === 'openings') {
    // An arch: its foot first, then for a round top the other side where its curve starts.
    const arch = input.style?.kind === 'arch';
    const end: MessageKey = arch && input.style?.top === 'round' ? 'plan.guide.archSpring' : 'plan.guide.openingEnd';
    switch (input.opening) {
      case null:
        return { ...none, message: 'plan.guide.noWall' };
      case 'start':
        return { ...none, message: arch ? 'plan.guide.archStart' : 'plan.guide.openingStart', canTap: true };
      case 'finish':
        return { ...none, message: end, canTap: true };
      case 'otherWall':
        return { ...none, message: 'plan.guide.sameWall' };
      case 'tooSmall':
        return { ...none, message: end };
      case 'full':
        return { ...none, message: 'plan.guide.full' };
    }
  }
  const walls = input.walls;
  if (walls) {
    const aim = input.aim;
    if (!aim || !aim.usable) return { ...none, message: aim?.reason === 'far' ? 'plan.guide.far' : 'plan.guide.down' };
    if (walls.tooClose) return { ...none, message: 'plan.guide.wallSpread' };
    const ask: MessageKey = walls.step.again
      ? 'plan.guide.wallAgain'
      : walls.step.wall === 'coming'
        ? 'plan.guide.wallComing'
        : 'plan.guide.wallNext';
    if (!walls.step.last) return { ...none, message: ask, canTap: true };
    const corner = walls.corner;
    if (!corner?.usable) {
      const reason = corner?.reason;
      return {
        ...none,
        message:
          reason === 'far' ? 'plan.guide.far' : reason === 'narrow' ? 'plan.guide.wallTurn' : 'plan.guide.wallSpread',
      };
    }
    if (input.action === 'close') return { ...none, message: 'plan.guide.close', canTap: true, closes: true };
    if (input.action === 'tooClose') return { ...none, message: 'plan.guide.moveOn' };
    if (input.action === 'full') return { ...none, message: 'plan.guide.full' };
    return { ...none, message: ask, canTap: true };
  }
  const sight = input.sight;
  if (sight?.step === 'first') return { ...none, message: 'plan.guide.sightFirst', canTap: true };
  if (sight?.step === 'second' && !sight.corner.usable) {
    const reason = sight.corner.reason;
    return {
      ...none,
      message:
        reason === 'far' ? 'plan.guide.far' : reason === 'narrow' ? 'plan.guide.sightWider' : 'plan.guide.sightSame',
    };
  }
  const aim = input.aim;
  if (!sight && (!aim || !aim.usable)) {
    return { ...none, message: aim?.reason === 'far' ? 'plan.guide.far' : 'plan.guide.down' };
  }
  switch (input.action) {
    case 'close':
      return { ...none, message: 'plan.guide.close', canTap: true, closes: true };
    case 'tooClose':
      return { ...none, message: 'plan.guide.moveOn' };
    case 'full':
      return { ...none, message: 'plan.guide.full' };
    default:
      return {
        ...none,
        message: sight
          ? 'plan.guide.sightSecond'
          : input.found
            ? 'plan.guide.found'
            : input.corners === 0
              ? 'plan.guide.first'
              : 'plan.guide.next',
        canTap: true,
      };
  }
}

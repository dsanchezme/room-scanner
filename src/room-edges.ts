/**
 * A room from its edges aimed at live in AR (pure): where a wall meets the floor, the ceiling or
 * another wall, found in the camera picture (`image-edges.ts`) and put in meters with ARCore's
 * floor. Used by the edge test (`views/edge-test.ts`).
 *
 * - An edge along the floor is a wall's foot: cast onto ARCore's floor, one aim gives the whole
 *   wall's line. Where a skirting board of the floor's own tile meets the floor along a faint line
 *   and the wall along a strong one, the edge found is the skirting's top, on the wall's face: with
 *   the skirting's height (taped) it is cast that high instead. An edge along the ceiling gives the same once the ceiling's height is known, so a
 *   wall hidden by furniture down low is found from its top.
 * - An edge along the ceiling of a wall already found gives the ceiling's height.
 * - An upright edge (two walls meeting) is a corner seen: it checks the corner the walls give.
 *
 * The corners are where neighboring walls meet, so a corner behind a wardrobe is computed, never
 * aimed at; each says whether an upright edge saw it. What is still missing is counted as walls
 * (a room with right angles needs four, one aim each) and the ceiling's height (one aim). Session
 * space throughout; plan points are x and z.
 */
import { worldRay, type ArPlace } from './ar';
import { floorPoint, heightOnWall, type FloorLine } from './floor-line';
import { selfCrossing, type Vec2 } from './floor-plan';
import type { Vec3 } from './hull';

export const ROOM_EDGES = {
  /** An edge is upright when the plane through it and the camera is this close to upright (degrees). */
  uprightDeg: 10,
  /** Farthest an edge's end may be cast (meters). */
  maxReachM: 8,
  /** Shortest wall piece kept (meters). */
  minPieceM: 0.2,
  /** Two pieces are the same wall within this angle (degrees) and this offset (meters). */
  sameWallDeg: 10,
  sameWallM: 0.2,
  /** Neighboring walls meet at a corner when at least this far from parallel (degrees). */
  minCornerDeg: 25,
  /** Farthest a corner may be from the middle of where the phone was (meters). */
  maxRangeM: 12,
  /** An upright edge saw a corner when its line passes this close to it (meters). */
  cornerSeenM: 0.3,
  /** A ceiling edge fits a wall when both its ends meet the wall this close in height (meters)… */
  ceilingAgreeM: 0.1,
  /** …at a height in this range above the floor (meters). */
  minCeilingM: 1.9,
  maxCeilingM: 5,
  /** The walls a room with right angles needs, and the aims for the ceiling's height. */
  boxWalls: 4,
  heightAims: 1,
};
type Config = typeof ROOM_EDGES;

const DEG = Math.PI / 180;
const dot2 = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const unit2 = (v: Vec2): Vec2 => {
  const l = Math.hypot(v[0], v[1]);
  return [v[0] / l, v[1] / l];
};

/** Which edge of the room an edge in the picture is. */
export type EdgeKind = 'floor' | 'ceiling' | 'upright';

/** An edge of the picture (shares of its width and height) as the room's. */
export type PlacedEdge =
  | { kind: 'floor' | 'ceiling'; a: Vec2; b: Vec2 }
  /** An upright edge: a line on the plan from the camera, along which the corner stands. */
  | { kind: 'upright'; from: Vec2; dir: Vec2 }
  /** A ceiling edge before the ceiling's height is known: what it gave, if it fits a wall. */
  | { kind: 'ceilingHeight'; heightM: number; wall: number }
  | { kind: 'none'; reason: 'oblique' | 'far' | 'short' | 'noWall' };

/** What has been aimed at so far. */
export interface EdgeRoom {
  walls: MarkedWall[];
  /** Upright edges: lines on the plan from where the camera was. */
  uprights: { from: Vec2; dir: Vec2 }[];
  /** Heights of the ceiling above the floor, one per aim (meters). */
  heights: number[];
  /** Where the phone was at each aim, for the room's middle. */
  cameras: Vec2[];
}

/** A wall: its line on the plan, facing where it was seen from, and the pieces of it aimed at. */
export interface MarkedWall {
  line: FloorLine;
  /** Ends of every piece aimed at. */
  ends: Vec2[];
  /** Whether a piece came from the ceiling (its foot was hidden). */
  fromCeiling: boolean;
}

/** A corner of the outline: computed from two walls, and whether an upright edge saw it. */
export interface EdgeCorner {
  at: Vec2;
  seen: boolean;
}

/** The room as far as it is known, and what is still needed. */
export interface EdgeOutline {
  /** The corners in order round the room (counter-clockwise), when the walls close it. */
  corners: EdgeCorner[] | null;
  /** Walls still missing (at least), counted where the walls leave a gap. */
  missingWalls: number;
  heightM: number | null;
  /** Aims still needed: walls missing plus the ceiling's height when unknown. */
  aimsLeft: number;
}

export const emptyRoom = (): EdgeRoom => ({ walls: [], uprights: [], heights: [], cameras: [] });

/** The ceiling's height above the floor: the middle of the aims at it, or null before any. */
export function ceilingHeight(room: EdgeRoom): number | null {
  if (!room.heights.length) return null;
  const sorted = [...room.heights].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Where the ray through a point of the picture meets the level `y` (x and z), or null. */
function levelPoint(place: ArPlace, y: number, x: number, yy: number, cfg: Config): Vec2 | null {
  const { origin: o, direction: d } = worldRay(place, x, yy);
  if (Math.abs(d[1]) < 1e-6) return null;
  const s = (y - o[1]) / d[1];
  if (!(s > 0) || s > cfg.maxReachM) return null;
  return [o[0] + s * d[0], o[2] + s * d[2]];
}

/**
 * What an edge of the picture is in the room. The plane through the camera and the edge is upright
 * for an upright edge; otherwise the edge lies level, on the floor when it is seen looking down and
 * on the ceiling when looking up. A ceiling edge is cast onto the ceiling when its height is known;
 * before that it gives the height, from the wall it fits (`walls`).
 */
export function placeEdge(
  place: ArPlace,
  edge: { a: readonly [number, number]; b: readonly [number, number] },
  floorY: number,
  room: EdgeRoom,
  /** A skirting board's height (meters): edges along the floor are its top, on the wall's face. */
  skirtingM = 0,
  cfg: Config = ROOM_EDGES,
): PlacedEdge {
  const ra = worldRay(place, edge.a[0], edge.a[1]);
  const rb = worldRay(place, edge.b[0], edge.b[1]);
  const da = ra.direction;
  const db = rb.direction;
  const n: Vec3 = [da[1] * db[2] - da[2] * db[1], da[2] * db[0] - da[0] * db[2], da[0] * db[1] - da[1] * db[0]];
  const nLength = Math.hypot(n[0], n[1], n[2]);
  if (nLength < 1e-9) return { kind: 'none', reason: 'short' };
  if (Math.abs(n[1]) / nLength < Math.sin(cfg.uprightDeg * DEG)) {
    const along: Vec2 = [da[0] + db[0], da[2] + db[2]];
    if (Math.hypot(along[0], along[1]) < 1e-6) return { kind: 'none', reason: 'oblique' };
    return { kind: 'upright', from: [ra.origin[0], ra.origin[2]], dir: unit2(along) };
  }
  if (da[1] < 0 && db[1] < 0) {
    const footY = floorY + skirtingM;
    const a = floorPoint(place, footY, edge.a[0], edge.a[1], { maxReachM: cfg.maxReachM });
    const b = floorPoint(place, footY, edge.b[0], edge.b[1], { maxReachM: cfg.maxReachM });
    if (!a || !b) return { kind: 'none', reason: 'far' };
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < cfg.minPieceM) return { kind: 'none', reason: 'short' };
    return { kind: 'floor', a, b };
  }
  if (da[1] > 0 && db[1] > 0) {
    const height = ceilingHeight(room);
    if (height !== null) {
      const a = levelPoint(place, floorY + height, edge.a[0], edge.a[1], cfg);
      const b = levelPoint(place, floorY + height, edge.b[0], edge.b[1], cfg);
      if (!a || !b) return { kind: 'none', reason: 'far' };
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < cfg.minPieceM) return { kind: 'none', reason: 'short' };
      return { kind: 'ceiling', a, b };
    }
    // The wall it fits: both ends meet it at the same height, a ceiling's height.
    let best: { heightM: number; wall: number; spread: number } | null = null;
    room.walls.forEach((wall, i) => {
      const ha = heightOnWall(place, edge.a[0], edge.a[1], wall.line, floorY);
      const hb = heightOnWall(place, edge.b[0], edge.b[1], wall.line, floorY);
      if (ha === null || hb === null) return;
      const spread = Math.abs(ha - hb);
      const heightM = (ha + hb) / 2;
      if (spread > cfg.ceilingAgreeM || heightM < cfg.minCeilingM || heightM > cfg.maxCeilingM) return;
      if (!best || spread < best.spread) best = { heightM, wall: i, spread };
    });
    const found = best as { heightM: number; wall: number } | null;
    return found
      ? { kind: 'ceilingHeight', heightM: found.heightM, wall: found.wall }
      : { kind: 'none', reason: 'noWall' };
  }
  return { kind: 'none', reason: 'oblique' };
}

/** The line through some plan points with the least spread across it, facing `inside`. */
function fitWall(points: readonly Vec2[], inside: Vec2): FloorLine {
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
  let normal: Vec2 = [-Math.sin(angle), Math.cos(angle)];
  if (dot2(normal, [inside[0] - mx, inside[1] - mz]) < 0) normal = [-normal[0], -normal[1]];
  return { at: [mx, mz], normal };
}

const offsetOf = (line: FloorLine, p: Vec2) =>
  (p[0] - line.at[0]) * line.normal[0] + (p[1] - line.at[1]) * line.normal[1];

/**
 * The room with one more edge placed (a new object; the old one is left as it was). A wall piece
 * joins the wall it lies along, or starts a new one; a ceiling height is added to the others.
 * `camera` is where the phone was (x and z): the wall faces it.
 */
export function addEdge(room: EdgeRoom, placed: PlacedEdge, camera: Vec2, cfg: Config = ROOM_EDGES): EdgeRoom {
  const next: EdgeRoom = {
    walls: room.walls.map((w) => ({ ...w, ends: [...w.ends] })),
    uprights: [...room.uprights],
    heights: [...room.heights],
    cameras: [...room.cameras, camera],
  };
  if (placed.kind === 'upright') next.uprights.push({ from: placed.from, dir: placed.dir });
  else if (placed.kind === 'ceilingHeight') next.heights.push(placed.heightM);
  else if (placed.kind === 'floor' || placed.kind === 'ceiling') {
    const piece = fitWall([placed.a, placed.b], camera);
    const same = next.walls.findIndex(
      (w) =>
        Math.abs(dot2(w.line.normal, piece.normal)) >= Math.cos(cfg.sameWallDeg * DEG) &&
        dot2(w.line.normal, piece.normal) > 0 &&
        Math.abs(offsetOf(w.line, piece.at)) <= cfg.sameWallM,
    );
    const fromCeiling = placed.kind === 'ceiling';
    if (same >= 0) {
      const wall = next.walls[same];
      wall.ends.push(placed.a, placed.b);
      wall.line = fitWall(wall.ends, camera);
      wall.fromCeiling = wall.fromCeiling && fromCeiling;
    } else next.walls.push({ line: piece, ends: [placed.a, placed.b], fromCeiling });
  } else return room;
  return next;
}

/** Where two wall lines cross (x and z), or null when (nearly) parallel. */
function meet(a: FloorLine, b: FloorLine): Vec2 | null {
  const det = a.normal[0] * b.normal[1] - a.normal[1] * b.normal[0];
  if (Math.abs(det) < 1e-9) return null;
  const ca = dot2(a.normal, a.at as Vec2);
  const cb = dot2(b.normal, b.at as Vec2);
  return [(ca * b.normal[1] - cb * a.normal[1]) / det, (a.normal[0] * cb - b.normal[0] * ca) / det];
}

/** How far a point is from a line on the plan from `from` along `dir`, ahead of it only. */
function rayGap(ray: { from: Vec2; dir: Vec2 }, p: Vec2): number {
  const d: Vec2 = [p[0] - ray.from[0], p[1] - ray.from[1]];
  const along = dot2(d, ray.dir);
  if (along <= 0) return Infinity;
  return Math.abs(d[0] * ray.dir[1] - d[1] * ray.dir[0]);
}

/**
 * The room's outline from the walls aimed at. Round the middle of where the phone was, walls are
 * ordered by the way they face; neighbors meet at a corner. Where neighbors turn by a half turn or
 * more (or are parallel), walls are missing between them: as many as quarter turns, less one (a
 * room with right angles), so one wall alone lacks three. The outline closes only with no gap.
 */
export function roomOutline(room: EdgeRoom, cfg: Config = ROOM_EDGES): EdgeOutline {
  const heightM = ceilingHeight(room);
  const walls = room.walls;
  const leftFor = (missing: number) => missing + (heightM === null ? cfg.heightAims : 0);
  if (!walls.length) return { corners: null, missingWalls: cfg.boxWalls, heightM, aimsLeft: leftFor(cfg.boxWalls) };
  // Facing out of the room: the opposite of each wall's normal.
  const out = walls
    .map((w, i) => ({ i, angle: Math.atan2(-w.line.normal[1], -w.line.normal[0]) }))
    .sort((a, b) => a.angle - b.angle);
  let missing = 0;
  const corners: EdgeCorner[] = [];
  for (let k = 0; k < out.length; k++) {
    const a = out[k];
    const b = out[(k + 1) % out.length];
    let turn = (b.angle - a.angle) / DEG;
    if (out.length === 1 || turn <= 0) turn += 360;
    if (turn >= 180 - cfg.minCornerDeg) {
      missing += Math.max(1, Math.round(turn / 90) - 1);
      continue;
    }
    if (turn < cfg.minCornerDeg) continue;
    const at = meet(walls[a.i].line, walls[b.i].line);
    if (at) corners.push({ at, seen: room.uprights.some((u) => rayGap(u, at) <= cfg.cornerSeenM) });
  }
  // Too few walls to know the room's shape: a room with right angles needs `boxWalls`.
  missing = Math.max(missing, cfg.boxWalls - walls.length);
  const middle: Vec2 = room.cameras.length
    ? [
        room.cameras.reduce((s, c) => s + c[0], 0) / room.cameras.length,
        room.cameras.reduce((s, c) => s + c[1], 0) / room.cameras.length,
      ]
    : [0, 0];
  const closes =
    missing === 0 &&
    corners.length >= 3 &&
    corners.every((c) => Math.hypot(c.at[0] - middle[0], c.at[1] - middle[1]) <= cfg.maxRangeM) &&
    !selfCrossing(corners.map((c) => c.at));
  return { corners: closes ? corners : null, missingWalls: missing, heightM, aimsLeft: leftFor(missing) };
}

/** The next thing to aim at, for the line under the reticle. */
export type EdgeNext = 'floor' | 'wall' | 'height' | 'check' | 'done';

/**
 * What to ask for next: ARCore's floor first; then the walls (their foot, or their top when hidden);
 * then the ceiling's height; then, with the room closed, the corners not yet seen, to check them.
 */
export function edgeNext(floorFound: boolean, outline: EdgeOutline): EdgeNext {
  if (!floorFound) return 'floor';
  if (outline.missingWalls > 0 || !outline.corners) return 'wall';
  if (outline.heightM === null) return 'height';
  return outline.corners.every((c) => c.seen) ? 'done' : 'check';
}

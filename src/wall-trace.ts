/**
 * A room traced wall by wall (pure): the user goes round the room and, for each wall in turn,
 * puts the reticle where the floor meets it at two points, near its two ends. Each wall's line on
 * the floor comes from its points, and each corner is where a wall meets the next one, so a corner
 * behind a wardrobe or a plant is computed, never aimed at, and the room may have any number of
 * walls, recesses (an L) included: the walls' order round the room, not the way they face, says
 * which meet. Used by the trace (`views/plan-trace.ts`) as its main way to take the outline.
 *
 * Why: the reticle on the floor proved the surest measurement on a phone without depth (the wall
 * test: a wall repeated within ±0.4 cm and 0.9°), and two points per wall are easy to explain.
 * A wall's line swings with a short stretch of points, so each wall between two corners must have
 * its points span a good share of it, and walls nearly square to the room's main walls are made
 * square (`squaredLines`). Plan points are x and z, in the AR session's space.
 */
import type { FloorLine } from './floor-line';
import { selfCrossing, type Vec2 } from './floor-plan';
import { fitWall, meet, ROOM_EDGES, spanOf, squaredLines, type MarkedWall, type ShortWall } from './room-edges';

export const WALL_TRACE = {
  /** Two points of one wall must be at least this far apart (meters). */
  minPointGapM: 0.3,
  /** Two more points of a wall already marked join it: within this angle (degrees) and offset (meters). */
  sameWallDeg: 10,
  sameWallM: 0.2,
  /** A wall and the next meet at a corner when at least this far from parallel (degrees). */
  minTurnDeg: 30,
  /** A corner is at most this far from the nearest point of its two walls (meters). */
  maxCornerM: 8,
  /** The points must span this much of each wall between two corners (meters), or this share of it when less. */
  minSpanM: 1,
  minSpanShare: 1 / 3,
  /** Slack on the span, for the aim (meters). */
  spanSlackM: 0.02,
  /** Walls this close to square with the room's main walls (degrees) are made square. */
  squareDeg: 5,
  /** The fewest and most walls of a room. */
  minWalls: 3,
  maxWalls: 40,
} as const;
type Config = typeof WALL_TRACE;

const DEG = Math.PI / 180;

/** A wall marked: the points of its foot (two or more), and where the phone was, on the room's side. */
export interface TracedWall {
  points: Vec2[];
  inside: Vec2;
}

/** The walls with one more pair of points: joined to the wall they lie along, or a new wall after the others. */
export function addWallPoints(
  walls: readonly TracedWall[],
  a: Vec2,
  b: Vec2,
  inside: Vec2,
  cfg: Config = WALL_TRACE,
): { walls: TracedWall[]; joined: number | null } {
  const piece = fitWall([a, b], inside);
  const offset = (line: FloorLine, p: Vec2) =>
    (p[0] - line.at[0]) * line.normal[0] + (p[1] - line.at[1]) * line.normal[1];
  let joined: number | null = null;
  let best = Infinity;
  walls.forEach((wall, i) => {
    const line = fitWall(wall.points, wall.inside);
    const cos = line.normal[0] * piece.normal[0] + line.normal[1] * piece.normal[1];
    const gap = Math.max(Math.abs(offset(line, a)), Math.abs(offset(line, b)));
    if (cos >= Math.cos(cfg.sameWallDeg * DEG) && gap <= cfg.sameWallM && gap < best) {
      best = gap;
      joined = i;
    }
  });
  const next = walls.map((w) => ({ points: [...w.points], inside: w.inside }));
  if (joined === null) next.push({ points: [a, b], inside });
  else next[joined].points.push(a, b);
  return { walls: next, joined };
}

/** Why a wall and the next give no corner: nearly parallel, or meeting too far from their points. */
export type CornerProblem = 'parallel' | 'far';

/** The outline the walls give so far. */
export interface WallTraceShape {
  /** Each wall's line on the floor, made square when nearly so. */
  lines: FloorLine[];
  /** The corner between wall k and wall k + 1, for each wall but the last; null where there is none. */
  corners: (Vec2 | null)[];
  /** The corner between the last wall and the first, closing the room; null with too few walls or none. */
  closing: Vec2 | null;
  /** The first corner (index into `corners`, or `corners.length` for the closing one) with no corner, and why. */
  problem: { corner: number; reason: CornerProblem } | null;
  /** Walls between two corners whose points span too little of them: each needs points near its other end. */
  shortWalls: ShortWall[];
  /** The room closes: enough walls, every corner found, no short wall, and no wall crossing another. */
  closes: boolean;
  /** The outline's corners in order round the room, when it closes: the closing corner first. */
  outline: Vec2[] | null;
}

/** The outline of the walls traced so far, in the order they were marked round the room. */
export function wallTraceShape(walls: readonly TracedWall[], cfg: Config = WALL_TRACE): WallTraceShape {
  const marked: MarkedWall[] = walls.map((w) => ({
    line: fitWall(w.points, w.inside),
    ends: w.points,
    fromCeiling: false,
  }));
  const lines = squaredLines(marked, { ...ROOM_EDGES, squareDeg: cfg.squareDeg });
  const n = walls.length;
  const cornerOf = (i: number, j: number): { at: Vec2 | null; reason: CornerProblem | null } => {
    const [a, b] = [lines[i], lines[j]];
    const sin = Math.abs(a.normal[0] * b.normal[1] - a.normal[1] * b.normal[0]);
    if (sin < Math.sin(cfg.minTurnDeg * DEG)) return { at: null, reason: 'parallel' };
    const at = meet(a, b);
    if (!at) return { at: null, reason: 'parallel' };
    const reach = Math.min(
      ...[...walls[i].points, ...walls[j].points].map((p) => Math.hypot(p[0] - at[0], p[1] - at[1])),
    );
    return reach > cfg.maxCornerM ? { at: null, reason: 'far' } : { at, reason: null };
  };
  const found = Array.from({ length: Math.max(0, n - 1) }, (_, k) => cornerOf(k, k + 1));
  const last = n >= cfg.minWalls ? cornerOf(n - 1, 0) : null;
  const corners = found.map((c) => c.at);
  const closing = last?.at ?? null;
  const k = found.findIndex((c) => c.reason);
  const problem =
    k >= 0
      ? { corner: k, reason: found[k].reason! }
      : last?.reason
        ? { corner: found.length, reason: last.reason }
        : null;
  // A wall's two corners: the one before it (the closing one for the first wall) and the one after it.
  const before = (i: number) => (i === 0 ? closing : corners[i - 1]);
  const after = (i: number) => (i === n - 1 ? closing : corners[i]);
  const shortWalls = walls.flatMap((wall, i): ShortWall[] => {
    const [p, q] = [before(i), after(i)];
    if (!p || !q) return [];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const [s0, s1] = spanOf(wall.points, lines[i]);
    const neededM = Math.min(cfg.minSpanM, cfg.minSpanShare * length);
    return s1 - s0 < neededM - cfg.spanSlackM ? [{ wall: i, spanM: s1 - s0, neededM }] : [];
  });
  const all = closing && corners.every((c) => c) ? [closing, ...(corners as Vec2[])] : null;
  const closes = !!all && n >= cfg.minWalls && !shortWalls.length && !selfCrossing(all);
  return { lines, corners, closing, problem, shortWalls, closes, outline: closes ? all : null };
}

/** Where the aim is: on the floor and usable, or not (looking too little down, or too far). */
export type WallAimState = 'ok' | 'up' | 'far';

/** What the screen asks for while tracing wall by wall, and what the buttons can do. */
export interface WallTraceStep {
  message:
    | 'plan.walls.first'
    | 'plan.walls.second'
    | 'plan.walls.next'
    | 'plan.walls.spread'
    | 'plan.walls.parallel'
    | 'plan.walls.far'
    | 'plan.walls.short'
    | 'plan.walls.shorts'
    | 'plan.walls.crossing'
    | 'plan.walls.close'
    | 'plan.guide.down'
    | 'plan.guide.far';
  values?: Record<string, string | number>;
  /** A tap marks the point under the aim. */
  canMark: boolean;
  /** The room can be closed now. */
  canClose: boolean;
}

/**
 * The step while tracing wall by wall: the first point of a wall, then its second (far enough
 * from the first, along the same wall); then the next wall round the room. What stops the room
 * from closing comes first (two walls that do not meet, a wall with too short a stretch), named by
 * the walls' numbers; once it can close, closing is offered while more walls may still be marked.
 */
export function wallTraceStep(
  walls: readonly TracedWall[],
  pending: Vec2 | null,
  aim: { state: WallAimState; point: Vec2 | null },
  cfg: Config = WALL_TRACE,
): WallTraceStep {
  const shape = wallTraceShape(walls, cfg);
  const canMark = aim.state === 'ok' && walls.length < cfg.maxWalls;
  const canClose = shape.closes && !pending;
  const n = walls.length;
  const ask = (message: WallTraceStep['message'], values?: WallTraceStep['values'], mark = canMark): WallTraceStep => ({
    message,
    ...(values ? { values } : {}),
    canMark: mark,
    canClose,
  });
  if (aim.state !== 'ok') return ask(aim.state === 'far' ? 'plan.guide.far' : 'plan.guide.down', undefined, false);
  if (pending) {
    const gap = aim.point ? Math.hypot(aim.point[0] - pending[0], aim.point[1] - pending[1]) : 0;
    if (gap < cfg.minPointGapM) return ask('plan.walls.spread', { cm: Math.round(cfg.minPointGapM * 100) }, false);
    return ask('plan.walls.second', { n: n + 1 });
  }
  if (shape.problem && shape.problem.corner < n - 1) {
    const k = shape.problem.corner;
    return ask(shape.problem.reason === 'far' ? 'plan.walls.far' : 'plan.walls.parallel', { a: k + 1, b: k + 2 });
  }
  if (shape.shortWalls.length === 1) {
    const s = shape.shortWalls[0];
    return ask('plan.walls.short', { n: s.wall + 1, m: s.neededM.toFixed(2) });
  }
  if (shape.shortWalls.length)
    return ask('plan.walls.shorts', { walls: shape.shortWalls.map((s) => s.wall + 1).join(', ') });
  if (canClose) return ask('plan.walls.close', { n });
  if (shape.closing && shape.corners.every((c) => c) && n >= cfg.minWalls) return ask('plan.walls.crossing');
  return ask(n === 0 ? 'plan.walls.first' : 'plan.walls.next', { n: n + 1 });
}

/**
 * Each wall as drawn while tracing: between its two corners where they are known; else over the
 * stretch its points cover, `overhangM` more each way, a corner taking the place of the nearer end.
 */
export function wallSegments(walls: readonly TracedWall[], shape: WallTraceShape, overhangM = 0.5): [Vec2, Vec2][] {
  const n = walls.length;
  return walls.map((wall, i): [Vec2, Vec2] => {
    const line = shape.lines[i];
    const along: Vec2 = [-line.normal[1], line.normal[0]];
    const at = (s: number): Vec2 => [line.at[0] + s * along[0], line.at[1] + s * along[1]];
    const pos = (p: Vec2) => (p[0] - line.at[0]) * along[0] + (p[1] - line.at[1]) * along[1];
    let [s0, s1] = spanOf(wall.points, line);
    s0 -= overhangM;
    s1 += overhangM;
    const before = i === 0 ? shape.closing : shape.corners[i - 1];
    const after = i === n - 1 ? shape.closing : shape.corners[i];
    for (const corner of [before, after]) {
      if (!corner) continue;
      const s = pos(corner);
      if (Math.abs(s - s0) <= Math.abs(s - s1)) s0 = s;
      else s1 = s;
    }
    return [at(s0), at(s1)];
  });
}

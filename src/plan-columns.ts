/**
 * Columns of a traced room (pure): solid pieces of the building that stand in it, drawn filled on
 * the plan like walls and as boxes in the model, apart from the room's outline.
 *
 * The outline is traced through the room's own corners, behind a column (aimed at directly, or
 * found from the walls, `wall-finder.ts`); then each column is taken from the corners of it that
 * show, tapped on the floor (`columnFrom`):
 *
 * - one corner: a column in a corner of the room, filling it from that corner of the room to the
 *   tapped one, its faces running along the two walls;
 * - two corners: a column along a wall (a pilaster), from the wall to its two tapped corners;
 * - three corners: a column standing on its own, the parallelogram they give (the fourth corner
 *   across from the middle one).
 *
 * Sizes come from the AR tracking, like every traced size: ESTIMATED.
 */

/** A point on the floor, seen from above (x, z or plan x, y), meters. */
export type Point = [number, number];

/** A column's footprint: its corners round it, meters. */
export interface Column {
  corners: Point[];
}

export const COLUMNS = {
  /** A tapped corner this far at most from the room's corner or wall it stands against (meters). */
  maxReachM: 1.2,
  /** A column's side is at least this long (meters): shorter, two taps on one spot. */
  minSideM: 0.08,
  /** …and at most this long: longer, it is a wall or a mistake. */
  maxSideM: 2,
  /** A free-standing column's corners turn at least this much off straight (degrees). */
  minTurnDeg: 60,
  /** Columns a room takes at most. */
  maxColumns: 20,
};

/** What the corners tapped so far give: a column, or why not. */
export type ColumnShape =
  | { ok: true; kind: 'corner' | 'wall' | 'free'; column: Column }
  | { ok: false; reason: 'far' | 'small' | 'big' | 'angle' };

/** The column the tapped corners (1–3, in order round it) give in a room with this outline. */
export function columnFrom(taps: readonly Point[], outline: readonly Point[], cfg = COLUMNS): ColumnShape {
  if (taps.length === 1) return inCorner(taps[0], outline, cfg);
  if (taps.length === 2) return alongWall(taps[0], taps[1], outline, cfg);
  if (taps.length === 3) return standing(taps[0], taps[1], taps[2], cfg);
  return { ok: false, reason: 'small' };
}

/** A column's two side lengths (meters): from its first corner to the second, and the second to the third. */
export function columnSides(column: Column): [number, number] {
  const [a, b, c] = column.corners;
  return [dist(a, b), dist(b, c)];
}

/** Reads a stored column: four finite points, or null. */
export function parseColumn(v: unknown, maxAbs = 1000): Column | null {
  if (typeof v !== 'object' || v === null) return null;
  const corners = (v as { corners?: unknown }).corners;
  if (!Array.isArray(corners) || corners.length !== 4) return null;
  const out: Point[] = [];
  for (const p of corners) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const [x, y] = p as unknown[];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (Math.abs(x) > maxAbs || Math.abs(y) > maxAbs) return null;
    out.push([x, y]);
  }
  return { corners: out };
}

/** Reads a stored list of columns, dropping damaged ones. */
export function parseColumns(v: unknown, cfg = COLUMNS): Column[] {
  if (!Array.isArray(v)) return [];
  return v
    .flatMap((c) => {
      const column = parseColumn(c);
      return column ? [column] : [];
    })
    .slice(0, cfg.maxColumns);
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
const scale = (a: Point, k: number): Point => [a[0] * k, a[1] * k];
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];

function sized(sides: number[], cfg: typeof COLUMNS): ColumnShape | null {
  if (sides.some((s) => s < cfg.minSideM)) return { ok: false, reason: 'small' };
  if (sides.some((s) => s > cfg.maxSideM)) return { ok: false, reason: 'big' };
  return null;
}

/**
 * A column in a corner of the room: from the room's corner nearest the tap to the tap, its faces
 * parallel to the two walls that meet there (a parallelogram; a rectangle in a square corner).
 */
function inCorner(p: Point, outline: readonly Point[], cfg: typeof COLUMNS): ColumnShape {
  const n = outline.length;
  let best = -1;
  for (let i = 0; i < n; i++) if (best < 0 || dist(p, outline[i]) < dist(p, outline[best])) best = i;
  if (best < 0 || dist(p, outline[best]) > cfg.maxReachM * Math.SQRT2) return { ok: false, reason: 'far' };
  const c = outline[best];
  const [u, v] = [sub(outline[(best + n - 1) % n], c), sub(outline[(best + 1) % n], c)];
  const det = cross(u, v);
  if (Math.abs(det) < 1e-9) return { ok: false, reason: 'angle' };
  // p − c = s·u + t·v: the column runs s along one wall and t along the other.
  const d = sub(p, c);
  const s = cross(d, v) / det;
  const t = cross(u, d) / det;
  const [q1, q2] = [add(c, scale(u, s)), add(c, scale(v, t))];
  // The tap must be inside the corner, and the column shorter than each wall.
  if (s <= 0 || t <= 0 || s >= 1 || t >= 1) return { ok: false, reason: 'far' };
  const bad = sized([dist(c, q1), dist(c, q2)], cfg);
  if (bad) return bad;
  return { ok: true, kind: 'corner', column: { corners: [c, q1, p, q2] } };
}

/** A column along a wall: from the wall out to its two tapped corners, its sides square to the wall. */
function alongWall(p1: Point, p2: Point, outline: readonly Point[], cfg: typeof COLUMNS): ColumnShape {
  const n = outline.length;
  let best: { feet: [Point, Point]; reach: number } | null = null;
  for (let i = 0; i < n; i++) {
    const [a, b] = [outline[i], outline[(i + 1) % n]];
    const length = dist(a, b);
    if (length < 1e-9) continue;
    const dir = scale(sub(b, a), 1 / length);
    const foot = (p: Point) => {
      const along = (p[0] - a[0]) * dir[0] + (p[1] - a[1]) * dir[1];
      return { along, at: add(a, scale(dir, along)), off: Math.abs(cross(dir, sub(p, a))) };
    };
    const [f1, f2] = [foot(p1), foot(p2)];
    // Both feet on this wall, and both corners within reach of it.
    if (Math.min(f1.along, f2.along) < 0 || Math.max(f1.along, f2.along) > length) continue;
    if (Math.max(f1.off, f2.off) > cfg.maxReachM) continue;
    const reach = f1.off + f2.off;
    if (!best || reach < best.reach) best = { feet: [f1.at, f2.at], reach };
  }
  if (!best) return { ok: false, reason: 'far' };
  const [f1, f2] = best.feet;
  const bad = sized([dist(f1, p1), dist(p1, p2), dist(f2, p2)], cfg);
  if (bad) return bad;
  return { ok: true, kind: 'wall', column: { corners: [f1, p1, p2, f2] } };
}

/** A column on its own: three of its corners, the fourth across from the middle one. */
function standing(a: Point, b: Point, c: Point, cfg: typeof COLUMNS): ColumnShape {
  const [ba, bc] = [sub(a, b), sub(c, b)];
  const bad = sized([Math.hypot(...ba), Math.hypot(...bc)], cfg);
  if (bad) return bad;
  const sin = Math.abs(cross(ba, bc)) / (Math.hypot(...ba) * Math.hypot(...bc));
  if (sin < Math.sin((cfg.minTurnDeg * Math.PI) / 180)) return { ok: false, reason: 'angle' };
  return { ok: true, kind: 'free', column: { corners: [a, b, c, sub(add(a, c), b)] } };
}

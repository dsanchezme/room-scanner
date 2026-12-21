import {
  parseCeilingKind,
  parseCornerHeights,
  parseOpening,
  PLAN,
  selfCrossing,
  toPlan,
  topUnder,
  type CeilingKind,
  type FloorPlan,
  type Opening,
  type Vec2,
} from './floor-plan';
import type { Vec3 } from './hull';
import { COLUMNS } from './plan-columns';
import { findCeiling, LAYOUT, polygonArea, toModel, type RoomLayout } from './room-layout';
import type { FoundOpening } from './room-openings';
import type { RoomCloud } from './room-points';

/**
 * A room traced by tapping (`floor-plan.ts`) in the same AR session as its walk (`ar-walk.ts`),
 * and how it replaces what the phone's processing would otherwise guess from the photos. Pure.
 *
 * Why: on the first real room the walls came from the edge of the floor hits, which follows the
 * furniture, and a picture was taken for a window behind curtains
 * (`docs/room-phone-field-test.md`). Corners the user tapped are where the walls are, whatever
 * the walls look like, and openings the user marked are the real ones. Because the trace and the
 * photos share one AR session, they share one space: the traced corners can stand in for the
 * walls found in the photos with no alignment.
 */

/** A trace in the walk's AR session space (meters, Y up), kept with the room until the walk is redone. */
export interface SessionTrace {
  /** Height of the floor in the session's space. */
  floorY: number;
  /** Corners on the floor, in the order they were tapped round the room. */
  corners: Vec3[];
  /** Floor to ceiling (meters), or null when it was skipped. Under a sloping ceiling, its highest point. */
  heightM: number | null;
  /** A sloping ceiling: its height above each corner (meters, same order as `corners`); missing when flat. */
  cornerHeightsM?: number[] | null;
  /** A translucent roof (a covered patio); missing for an ordinary ceiling. */
  ceiling?: CeilingKind;
  /** Columns standing in the room (`plan-columns.ts`): four corners each, on the floor. */
  columns?: Vec3[][];
  /** Doors and windows, along the traced walls (wall i from corner i to the next). */
  openings: Opening[];
  /**
   * Whether the user went through the doors and windows: then the marked ones are all there are,
   * and none are looked for in the photos. False when that step was left before it finished.
   */
  openingsMarked: boolean;
}

/** What a trace gives the processing: the room's layout and, if marked, its openings per wall. */
export interface TracedRoom {
  layout: RoomLayout;
  /** Openings of each wall of `layout.outline` (wall k from point k to the next), or null to look for them. */
  openings: FoundOpening[][] | null;
  /** The traced columns' footprints in the model frame (x z, meters). */
  columns: [number, number][][];
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A trace read back from storage: null unless it is well formed. */
export function parseTrace(value: unknown): SessionTrace | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isNumber(v.floorY) || !Array.isArray(v.corners)) return null;
  if (v.corners.length < PLAN.minCorners || v.corners.length > PLAN.maxCorners) return null;
  const corners: Vec3[] = [];
  for (const c of v.corners) {
    if (!Array.isArray(c) || c.length !== 3 || !c.every(isNumber)) return null;
    corners.push([c[0], c[1], c[2]]);
  }
  const heightM = isNumber(v.heightM) && v.heightM > 0 ? v.heightM : null;
  // A walk's trace is one room: no size in it reaches 100 m.
  const openings = (Array.isArray(v.openings) ? v.openings : []).flatMap((o) => {
    const opening = parseOpening(o, corners.length, 100);
    return opening ? [opening] : [];
  });
  const cornerHeightsM = parseCornerHeights(v.cornerHeightsM, corners.length);
  const ceiling = parseCeilingKind(v.ceiling);
  const columns = (Array.isArray(v.columns) ? v.columns : []).flatMap((c): Vec3[][] => {
    if (!Array.isArray(c) || c.length !== 4) return [];
    const points = c.filter((p): p is Vec3 => Array.isArray(p) && p.length === 3 && p.every(isNumber));
    return points.length === 4 ? [points.map((p): Vec3 => [p[0], p[1], p[2]])] : [];
  });
  return {
    floorY: v.floorY,
    corners,
    heightM,
    ...(cornerHeightsM ? { cornerHeightsM } : {}),
    ...(ceiling ? { ceiling } : {}),
    ...(columns.length ? { columns: columns.slice(0, COLUMNS.maxColumns) } : {}),
    openings,
    openingsMarked: v.openingsMarked === true,
  };
}

/** The floor plan of a trace (`toPlan`): its corners, heights, ceiling and openings. */
export function planOfTrace(trace: SessionTrace, now = Date.now()): FloorPlan {
  return toPlan(
    trace.corners,
    trace.heightM,
    trace.openings,
    now,
    trace.cornerHeightsM,
    trace.ceiling ?? null,
    trace.columns ?? [],
  );
}

/**
 * The room's layout from a trace: the floor where the user found it, the outline through the
 * tapped corners (counter-clockwise, turned so its longest wall runs along X and then the longer
 * side along X, centered, as `findLayout` gives it), and the height from the tape, the trace or,
 * failing both, the ceiling found in the points. A sloping ceiling traced corner by corner keeps
 * its corners' heights (a taped height, one number, cannot say how it slopes: it stays the
 * room's height, MEASURED, and the slope's shape is the trace's). Null when the trace cannot be a room (walls
 * that cross, too small), so the processing falls back to finding the walls in the photos.
 */
export function tracedRoom(
  trace: SessionTrace,
  cloud: RoomCloud,
  cameraYs: readonly number[],
  tapeHeightM: number | null,
): TracedRoom | null {
  const flat: Vec2[] = trace.corners.map((c) => [c[0], c[2]]);
  if (flat.length < PLAN.minCorners || selfCrossing(flat)) return null;
  if (Math.abs(polygonArea(flat)) < LAYOUT.minArea) return null;

  // Turned so the longest wall runs along X: a rectangular room's walls then lie on the axes.
  const walls = flat.map((a, k) => {
    const b = flat[(k + 1) % flat.length];
    return { dx: b[0] - a[0], dz: b[1] - a[1] };
  });
  const longest = walls.reduce((best, w) => (Math.hypot(w.dx, w.dz) > Math.hypot(best.dx, best.dz) ? w : best));
  let angle = Math.atan2(longest.dz, longest.dx);
  const turned = (a: number) => {
    const [c, s] = [Math.cos(a), Math.sin(a)];
    return flat.map(([x, z]): Vec2 => [c * x + s * z, -s * x + c * z]);
  };
  let outline = turned(angle);
  const extent = (k: 0 | 1) => Math.max(...outline.map((q) => q[k])) - Math.min(...outline.map((q) => q[k]));
  if (extent(1) > extent(0)) {
    angle += Math.PI / 2;
    outline = turned(angle);
  }
  const mid = (k: 0 | 1) => (Math.max(...outline.map((q) => q[k])) + Math.min(...outline.map((q) => q[k]))) / 2;
  const center: Vec2 = [mid(0), mid(1)];
  outline = outline.map(([u, v]) => [u - center[0], v - center[1]]);
  // Counter-clockwise, as the rest of the processing expects; the walls then run the other way.
  const reversed = polygonArea(outline) < 0;
  if (reversed) outline.reverse();
  const sloped = trace.cornerHeightsM?.length === flat.length ? [...trace.cornerHeightsM] : null;
  if (sloped && reversed) sloped.reverse();

  const heightTaped = tapeHeightM != null && tapeHeightM > 0;
  const ceiling = heightTaped || trace.heightM != null || sloped ? null : findCeiling(cloud, cameraYs, trace.floorY);
  const height = sloped
    ? Math.max(...sloped)
    : heightTaped
      ? tapeHeightM
      : (trace.heightM ?? ceiling!.y - trace.floorY);

  const layout: RoomLayout = {
    floorY: trace.floorY,
    ceilingY: trace.floorY + height,
    ceilingSeen: ceiling ? ceiling.seen : true,
    heightTaped,
    wallsFromFloor: false,
    // The user stood at every corner: the walls are where the outline says.
    wallSupport: 1,
    angle,
    center,
    outline,
    ...(sloped ? { cornerHeights: sloped } : {}),
  };
  const topAt = (k: number, s: number) => {
    if (!sloped) return height;
    const [a, b] = [outline[k], outline[(k + 1) % outline.length]];
    const share = Math.max(0, Math.min(1, s / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1)));
    return sloped[k] + share * (sloped[(k + 1) % sloped.length] - sloped[k]);
  };
  return {
    layout,
    openings: trace.openingsMarked ? openingsByWall(trace, outline, reversed, topAt) : null,
    columns: (trace.columns ?? []).map((column) =>
      column.map((p): [number, number] => {
        const m = toModel(layout, p);
        return [m[0], m[2]];
      }),
    ),
  };
}

/**
 * The marked openings on the outline's walls. When the outline was reversed to run
 * counter-clockwise, traced wall j (corner j to j + 1) is outline wall n − 2 − j, run the other
 * way, so its places along the wall are measured from the other end. An opening ends at the
 * ceiling over it (`topAt`: the ceiling's height over wall k, s meters along it).
 */
function openingsByWall(
  trace: SessionTrace,
  outline: readonly Vec2[],
  reversed: boolean,
  topAt: (k: number, s: number) => number,
): FoundOpening[][] {
  const n = outline.length;
  const byWall: FoundOpening[][] = outline.map(() => []);
  for (const o of trace.openings) {
    const k = reversed ? (((n - 2 - o.wall) % n) + n) % n : o.wall;
    const [a, b] = [outline[k], outline[(k + 1) % n]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const from = Math.max(0, Math.min(length, reversed ? length - o.toM : o.fromM));
    const to = Math.max(0, Math.min(length, reversed ? length - o.fromM : o.toM));
    const ceiling = Math.min(topAt(k, from), topAt(k, to));
    const bottom = Math.max(0, Math.min(ceiling, o.bottomM));
    // A round top under a low ceiling loses rise, not its springing line (`topUnder`).
    const fitted = topUnder(o.topM, o.top === 'round' ? o.riseM : undefined, ceiling);
    const top = Math.max(bottom, fitted.top);
    if (to - from < PLAN.minOpeningM || top - bottom < PLAN.minOpeningM) continue;
    const rise = fitted.rise != null && fitted.rise <= top - bottom ? { rise: fitted.rise } : {};
    // Marked by the user: as sure as an opening gets.
    byWall[k].push({
      kind: o.kind,
      offset: from,
      width: to - from,
      bottom,
      height: top - bottom,
      ...rise,
      confidence: 1,
    });
  }
  for (const list of byWall) list.sort((p, q) => p.offset - q.offset);
  return byWall;
}

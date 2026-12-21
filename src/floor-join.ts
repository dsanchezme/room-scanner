import { openingEnds, signedArea, type FloorPlan, type OpeningKind, type Placement, type Vec2 } from './floor-plan';
import type { Vec3 } from './hull';
import { inward } from './plan-export';

/**
 * A floor of the house in one plan: the rooms of one floor traced one after another in a single
 * AR session (`views/floor-draw.ts`) share that session's space, so each room's place on the
 * floor is known exactly, with no matching. Each room keeps its own plan (first corner at the
 * origin, first wall along +x, as `toPlan` makes it) and its `Placement`: how that plan is turned
 * and moved into the frame of the walk's first room. Pure, so every rule is unit tested.
 *
 * A room traced on its own (on another day, or again after the walk) is placed by hand instead:
 * the user says which of its doors or arches is one already on the floor, and the room is turned
 * and moved so the two meet, on either side of the wall (`placeByDoor`). A floor with no walk
 * starts from one such room (`startFloor`).
 *
 * A room drawn again on its own gets a new plan with no placement, and leaves its floor's plan
 * until it is walked or placed again. Rooms of two different frames are never mixed: each walk
 * has its own, and the floor's plan is the frame with the most rooms.
 */

export const FLOOR = {
  /**
   * Two walls of two rooms facing each other closer than this (meters) are one wall between
   * them, of that thickness: the thickest inner wall of a house, an old load-bearing one.
   */
  maxWallM: 0.6,
  /** …and at least this far apart: closer, the two faces are drawn as one line (rooms placed touching). */
  minWallM: 0.03,
  /** Facing means within this many degrees of opposite, and both ends at about the same distance. */
  wallAngleDeg: 5,
  /** Walls that face each other along less than this (meters) are a corner touching, not a wall. */
  minWallOverlapM: 0.2,
  /** Two doorways said to be one may differ this much in width (meters) before the screen warns. */
  doorWidthMissM: 0.1,
  /** Two rooms overlapping more than this (square meters) were placed wrong: the tracking drifted. */
  overlapM2: 0.25,
  /** Grid step for measuring the overlap (meters). */
  overlapGridM: 0.05,
};

/** A plan's frame in an AR session: its first corner, and the direction of its first wall (radians). */
export interface SessionFrame {
  origin: Vec3;
  angle: number;
}

/** The frame `toPlan` gives the plan of these corners (session space): the same origin and turn. */
export function frameOf(corners: readonly Vec3[]): SessionFrame {
  const [a, b] = [corners[0], corners[1]];
  return { origin: a, angle: Math.atan2(b[2] - a[2], b[0] - a[0]) };
}

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;

/**
 * Where a room traced in the same session as the floor's first room sits on the floor: plan
 * point p is at session point o + R(a)·p, and the floor's frame is F(s) = R(−A)·(s − O), so the
 * room's plan goes to R(a − A)·p + R(−A)·(o − O) on the floor.
 */
export function placementIn(floor: SessionFrame, room: SessionFrame, walk: string): Placement {
  const [dx, dz] = [room.origin[0] - floor.origin[0], room.origin[2] - floor.origin[2]];
  const [c, s] = [Math.cos(-floor.angle), Math.sin(-floor.angle)];
  let angle = room.angle - floor.angle;
  // Kept within ±π, so a stored placement never grows round after round.
  angle = Math.atan2(Math.sin(angle), Math.cos(angle));
  return { walk, x: round(dx * c - dz * s, 3), y: round(dx * s + dz * c, 3), angle: round(angle, 6) };
}

/** Points of a plan (its corners, a column's) moved onto its floor: as drawn when it has no placement. */
function placedPoints(plan: FloorPlan, points: readonly Vec2[]): Vec2[] {
  const p = plan.placement;
  if (!p) return points.map(([x, y]): Vec2 => [x, y]);
  const [c, s] = [Math.cos(p.angle), Math.sin(p.angle)];
  return points.map(([x, y]): Vec2 => [round(x * c - y * s + p.x, 4), round(x * s + y * c + p.y, 4)]);
}

/** A plan's corners on its floor: as drawn when it has no placement. */
export function placedCorners(plan: FloorPlan): Vec2[] {
  return placedPoints(plan, plan.corners);
}

/**
 * The plan moved onto its floor, its columns with it. Openings are kept along their walls, which
 * turning and moving the plan does not change; the placement itself is dropped (the corners now
 * include it).
 */
export function placedPlan(plan: FloorPlan): FloorPlan {
  const moved: FloorPlan = {
    ...plan,
    corners: placedCorners(plan),
    ...(plan.columns ? { columns: plan.columns.map((c) => ({ corners: placedPoints(plan, c.corners) })) } : {}),
  };
  delete moved.placement;
  return moved;
}

/** A door or an arch: an opening people walk through from one room to the next. */
export interface Doorway {
  /** Its index in the plan's openings. */
  index: number;
  kind: Extract<OpeningKind, 'door' | 'arch'>;
  wall: number;
  widthM: number;
  /** Its middle, on the wall (plan coordinates, meters). */
  center: Vec2;
  /** The way into the room, square to the wall. */
  inward: Vec2;
}

/** A plan's doors and arches, where they are and which way the room lies. */
export function doorwaysOf(plan: FloorPlan): Doorway[] {
  return plan.openings.flatMap((opening, index) => {
    if (opening.kind !== 'door' && opening.kind !== 'arch') return [];
    const [a, b] = openingEnds(plan.corners, opening);
    return [
      {
        index,
        kind: opening.kind,
        wall: opening.wall,
        widthM: Math.hypot(b[0] - a[0], b[1] - a[1]),
        center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Vec2,
        inward: inward(plan, opening.wall),
      },
    ];
  });
}

/** The first room of a floor that has no walk: its own plan's frame becomes the floor's. */
export function startFloor(walk: string): Placement {
  return { walk, x: 0, y: 0, angle: 0, start: true };
}

/**
 * Where a room traced on its own goes so that its doorway `roomDoor` is the doorway
 * `anchorDoor` of a room already on the floor (`anchor`, its plan moved onto the floor): the
 * room is turned so its inside faces away from the anchor's, and moved so the two doorways' middles
 * meet across the wall, `thicknessM` apart (0: the walls' faces touch). Plans are never mirrored,
 * so the match is unique.
 */
export function placeByDoor(
  anchor: { id: string; plan: FloorPlan },
  anchorDoor: number,
  room: FloorPlan,
  roomDoor: number,
  walk: string,
  thicknessM?: number,
): Placement | null {
  const there = doorwaysOf(anchor.plan).find((d) => d.index === anchorDoor);
  const here = doorwaysOf(room).find((d) => d.index === roomDoor);
  if (!there || !here) return null;
  const turn = Math.atan2(-there.inward[1], -there.inward[0]) - Math.atan2(here.inward[1], here.inward[0]);
  const angle = Math.atan2(Math.sin(turn), Math.cos(turn));
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const gap = thicknessM ?? 0;
  const target: Vec2 = [there.center[0] - there.inward[0] * gap, there.center[1] - there.inward[1] * gap];
  const [px, py] = here.center;
  return {
    walk,
    x: round(target[0] - (px * c - py * s), 3),
    y: round(target[1] - (px * s + py * c), 3),
    angle: round(angle, 6),
    byDoor: thicknessM ? { room: anchor.id, thicknessM } : { room: anchor.id },
  };
}

/** Whether two doorways said to be one are about as wide: else the user likely picked the wrong one. */
export function doorsAgree(a: Doorway, b: Doorway, cfg = FLOOR): boolean {
  return Math.abs(a.widthM - b.widthM) <= cfg.doorWidthMissM;
}

/**
 * A wall between two rooms of the floor: a wall of one and a wall of the other facing each other
 * across a gap no thicker than a wall (each room is traced along its own face of it).
 */
export interface WallBetween {
  rooms: [string, string];
  names: [string, string];
  /** The gap between the two faces (meters): the wall's thickness, from the trace or taped at a door. */
  thicknessM: number;
  /** Taped at a door frame when one of the two rooms was placed against the other by a door (MEASURED). */
  taped: boolean;
  /**
   * The solid wall between the two faces, as quadrilaterals around it (floor coordinates,
   * meters): one piece between each two doors, arches or windows, which are left open.
   */
  pieces: Vec2[][];
}

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];

/** The stretches of [from, to] left once the intervals `cuts` are taken out (at least a centimeter each). */
function without(from: number, to: number, cuts: [number, number][]): [number, number][] {
  let parts: [number, number][] = [[from, to]];
  for (const [c0, c1] of cuts) {
    parts = parts.flatMap(([p0, p1]): [number, number][] => {
      if (c1 <= p0 || c0 >= p1) return [[p0, p1]];
      return [
        [p0, Math.min(c0, p1)],
        [Math.max(c1, p0), p1],
      ].filter(([a, b]) => b - a >= 0.01) as [number, number][];
    });
  }
  return parts;
}

/**
 * The walls between the rooms of a floor: for every wall of one room, the walls of the others
 * that run along it, facing it, a wall's thickness away (`FLOOR.minWallM`–`maxWallM`), along
 * at least `minWallOverlapM`. The thickness is ESTIMATED, the trace's gap, unless one room was
 * placed against the other by a door with a taped thickness and this is that wall (MEASURED).
 */
export function wallsBetween(rooms: readonly PlacedRoom[], cfg = FLOOR): WallBetween[] {
  const cosFacing = Math.cos((cfg.wallAngleDeg * Math.PI) / 180);
  const found: WallBetween[] = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const [ra, rb] = [rooms[i], rooms[j]];
      const taped = [
        ra.byDoor?.room === rb.id ? ra.byDoor : undefined,
        rb.byDoor?.room === ra.id ? rb.byDoor : undefined,
      ]
        .map((d) => d?.thicknessM)
        .find((v) => v !== undefined);
      const ca = ra.plan.corners;
      const cb = rb.plan.corners;
      for (let wa = 0; wa < ca.length; wa++) {
        const a0 = ca[wa];
        const a1 = ca[(wa + 1) % ca.length];
        const length = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
        if (length < cfg.minWallOverlapM) continue;
        const along: Vec2 = [(a1[0] - a0[0]) / length, (a1[1] - a0[1]) / length];
        const nA = inward(ra.plan, wa);
        for (let wb = 0; wb < cb.length; wb++) {
          const b0 = cb[wb];
          const b1 = cb[(wb + 1) % cb.length];
          const nB = inward(rb.plan, wb);
          if (dot(nA, nB) > -cosFacing) continue;
          // How far each end of b is beyond wall a (outside room a), and where along a.
          const out = (p: Vec2) => -dot([p[0] - a0[0], p[1] - a0[1]], nA);
          const at = (p: Vec2) => dot([p[0] - a0[0], p[1] - a0[1]], along);
          const [s0, s1] = [out(b0), out(b1)];
          if (Math.min(s0, s1) < cfg.minWallM || Math.max(s0, s1) > cfg.maxWallM) continue;
          const [t0, t1] = [Math.max(0, Math.min(at(b0), at(b1))), Math.min(length, Math.max(at(b0), at(b1)))];
          if (t1 - t0 < cfg.minWallOverlapM) continue;
          // Openings of either wall, as stretches along a, are left open through the wall.
          const cuts: [number, number][] = [
            ...ra.plan.openings.filter((o) => o.wall === wa).map((o): [number, number] => [o.fromM, o.toM]),
            ...rb.plan.openings
              .filter((o) => o.wall === wb)
              .map((o): [number, number] => {
                const [e0, e1] = openingEnds(cb, o);
                return [Math.min(at(e0), at(e1)), Math.max(at(e0), at(e1))];
              }),
          ];
          const onA = (t: number): Vec2 => [a0[0] + along[0] * t, a0[1] + along[1] * t];
          // The point of b's face straight across from a's point at t.
          const across = (t: number): Vec2 => {
            const p = onA(t);
            const s = dot([p[0] - b0[0], p[1] - b0[1]], nB) / dot(nA, nB);
            return [p[0] - nA[0] * s, p[1] - nA[1] * s];
          };
          const pieces = without(t0, t1, cuts).map(([u0, u1]) => [onA(u0), onA(u1), across(u1), across(u0)]);
          const gap = (s0 + s1) / 2;
          // The taped value is the door's wall; another wall the two rooms share keeps the trace's gap.
          const isTaped = taped !== undefined && Math.abs(gap - taped) <= 0.01;
          found.push({
            rooms: [ra.id, rb.id],
            names: [ra.name, rb.name],
            thicknessM: isTaped ? taped : round(gap, 3),
            taped: isTaped,
            pieces,
          });
        }
      }
    }
  }
  return found;
}

/** A space of a floor with its plan, if it has one. */
export interface FloorSpace {
  id: string;
  name: string;
  plan?: FloorPlan;
}

/** A room drawn in the floor's plan: its plan already moved onto the floor. */
export interface PlacedRoom {
  id: string;
  name: string;
  plan: FloorPlan;
  /** Set when it was placed by hand at a door rather than traced in the walk. */
  byDoor?: Placement['byDoor'];
  /** Set when the floor started from it, traced on its own. */
  start?: true;
}

export interface JoinedFloor {
  /** The walk the floor's plan comes from, or null when no room of the floor was walked with others. */
  walk: string | null;
  /** The rooms of that walk, in the order they were traced. */
  rooms: PlacedRoom[];
  /** The other spaces of the floor: no plan, a plan drawn on its own, or one from another walk. */
  left: { id: string; name: string; hasPlan: boolean }[];
}

/**
 * The plan of a floor from its spaces: the walk with the most rooms (on a tie, the latest), its
 * rooms moved onto the floor in the order they were traced, and every other space left out.
 */
export function joinFloor(spaces: readonly FloorSpace[]): JoinedFloor {
  const walks = new Map<string, FloorSpace[]>();
  for (const space of spaces) {
    const walk = space.plan?.placement?.walk;
    if (walk) walks.set(walk, [...(walks.get(walk) ?? []), space]);
  }
  const latest = (list: FloorSpace[]) => Math.max(...list.map((s) => s.plan!.createdAt));
  const best = [...walks.entries()].sort(([, a], [, b]) => b.length - a.length || latest(b) - latest(a))[0];
  const chosen = best?.[1] ?? [];
  const inWalk = new Set(chosen.map((s) => s.id));
  return {
    walk: best?.[0] ?? null,
    rooms: [...chosen]
      .sort((a, b) => a.plan!.createdAt - b.plan!.createdAt)
      .map((s) => {
        const { byDoor, start } = s.plan!.placement!;
        return {
          id: s.id,
          name: s.name,
          plan: placedPlan(s.plan!),
          ...(byDoor ? { byDoor } : {}),
          ...(start ? { start } : {}),
        };
      }),
    left: spaces.filter((s) => !inWalk.has(s.id)).map((s) => ({ id: s.id, name: s.name, hasPlan: !!s.plan })),
  };
}

/** Whether a point lies inside a polygon (even-odd rule). */
function inside(x: number, y: number, poly: readonly Vec2[]): boolean {
  let hit = false;
  for (let k = 0, m = poly.length - 1; k < poly.length; m = k++) {
    const [xk, yk] = poly[k];
    const [xm, ym] = poly[m];
    if (yk > y !== ym > y && x < ((xm - xk) * (y - yk)) / (ym - yk) + xk) hit = !hit;
  }
  return hit;
}

/** How much two rooms' outlines overlap (square meters), measured on a fine grid. */
export function overlapArea(a: readonly Vec2[], b: readonly Vec2[], cfg = FLOOR): number {
  const box = (p: readonly Vec2[]) => [
    Math.min(...p.map((q) => q[0])),
    Math.min(...p.map((q) => q[1])),
    Math.max(...p.map((q) => q[0])),
    Math.max(...p.map((q) => q[1])),
  ];
  const [ax0, ay0, ax1, ay1] = box(a);
  const [bx0, by0, bx1, by1] = box(b);
  const [x0, y0, x1, y1] = [Math.max(ax0, bx0), Math.max(ay0, by0), Math.min(ax1, bx1), Math.min(ay1, by1)];
  if (x1 <= x0 || y1 <= y0) return 0;
  const step = cfg.overlapGridM;
  let cells = 0;
  for (let x = x0 + step / 2; x < x1; x += step) {
    for (let y = y0 + step / 2; y < y1; y += step) if (inside(x, y, a) && inside(x, y, b)) cells++;
  }
  return cells * step * step;
}

/** What the floor's plan says, for the screen. Every size is ESTIMATED. */
export interface FloorFacts {
  rooms: number;
  /** The rooms' areas added up (square meters, two decimals): walls are lines, so they add nothing. */
  areaM2: number;
  /** The floor's outer box, along the first room's first wall and across it (centimeters). */
  lengthCm: number;
  widthCm: number;
  /** Pairs of rooms that overlap more than walls allow: the tracking drifted between them. */
  overlapping: [string, string][];
}

export function floorFacts(rooms: readonly PlacedRoom[], cfg = FLOOR): FloorFacts {
  const all = rooms.flatMap((r) => r.plan.corners);
  const span = (k: 0 | 1) => (all.length ? Math.max(...all.map((p) => p[k])) - Math.min(...all.map((p) => p[k])) : 0);
  const overlapping: [string, string][] = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      if (overlapArea(rooms[i].plan.corners, rooms[j].plan.corners, cfg) > cfg.overlapM2) {
        overlapping.push([rooms[i].name, rooms[j].name]);
      }
    }
  }
  // Each room's floor, less its columns.
  const area = rooms.reduce(
    (sum, r) =>
      sum +
      Math.abs(signedArea(r.plan.corners)) -
      (r.plan.columns ?? []).reduce((s, c) => s + Math.abs(signedArea(c.corners)), 0),
    0,
  );
  return {
    rooms: rooms.length,
    areaM2: Math.round(area * 100) / 100,
    lengthCm: Math.round(span(0) * 100),
    widthCm: Math.round(span(1) * 100),
    overlapping,
  };
}

/** An outer wall's thickness may be taped from 1 cm up to this (meters), as a wall between rooms. */
export const MAX_OUTER_WALL_M = 0.8;

/** An outer wall's thickness as stored for a floor, if it is one: else none (never a guess). */
export function outerThickness(stored: Record<string, number> | undefined, floor: string): number | null {
  const v = stored?.[floor.trim()];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0.01 && v <= MAX_OUTER_WALL_M ? v : null;
}

/** A stretch of a room's wall that another room's wall covers, and how thick the wall between is. */
interface Cover {
  from: number;
  to: number;
  gapM: number;
}

/**
 * The stretches of room `i`'s wall `wall` that another room's wall runs along, facing it, up to
 * a wall's thickness away (rooms traced touching, or a few centimeters into each other, count).
 */
function coversOf(rooms: readonly PlacedRoom[], i: number, wall: number, cfg: typeof FLOOR): Cover[] {
  const cosFacing = Math.cos((cfg.wallAngleDeg * Math.PI) / 180);
  const ra = rooms[i];
  const ca = ra.plan.corners;
  const a0 = ca[wall];
  const a1 = ca[(wall + 1) % ca.length];
  const length = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
  if (length < 1e-6) return [];
  const along: Vec2 = [(a1[0] - a0[0]) / length, (a1[1] - a0[1]) / length];
  const nA = inward(ra.plan, wall);
  const covers: Cover[] = [];
  rooms.forEach((rb, j) => {
    if (j === i) return;
    const cb = rb.plan.corners;
    for (let wb = 0; wb < cb.length; wb++) {
      if (dot(nA, inward(rb.plan, wb)) > -cosFacing) continue;
      const [b0, b1] = [cb[wb], cb[(wb + 1) % cb.length]];
      const out = (p: Vec2) => -dot([p[0] - a0[0], p[1] - a0[1]], nA);
      const at = (p: Vec2) => dot([p[0] - a0[0], p[1] - a0[1]], along);
      const [s0, s1] = [out(b0), out(b1)];
      if (Math.min(s0, s1) < -cfg.minWallM || Math.max(s0, s1) > cfg.maxWallM) continue;
      const [t0, t1] = [Math.max(0, Math.min(at(b0), at(b1))), Math.min(length, Math.max(at(b0), at(b1)))];
      if (t1 - t0 < cfg.minWallOverlapM) continue;
      covers.push({ from: t0, to: t1, gapM: Math.max(0, (s0 + s1) / 2) });
    }
  });
  return covers;
}

/** The outer walls of a floor, filled outwards at the thickness the user taped. */
export interface OuterWalls {
  /** Taped (MEASURED), meters. */
  thicknessM: number;
  /** Length of outer wall, along the rooms' faces (meters), doors and windows included. */
  lengthM: number;
  /** The solid wall as quadrilaterals (floor coordinates, meters): stretches, corners and joints. */
  pieces: Vec2[][];
}

/**
 * The walls of a floor's rooms that face outside: every stretch of a room's wall that no other
 * room's wall runs along (`coversOf`), filled outwards from the room's face at `thicknessM`, with
 * doors, windows and arches left open. Where two outer stretches meet at a corner that turns
 * round the house, the corner is filled up to where their outer faces meet (a miter). Where an
 * outer stretch reaches a wall between two rooms, it runs on across that wall's thickness, so the
 * front of two rooms side by side is one solid wall. A corner that turns into the house (an L's
 * inside) needs nothing: the two stretches overlap there.
 */
export function outerWalls(rooms: readonly PlacedRoom[], thicknessM: number, cfg = FLOOR): OuterWalls {
  const pieces: Vec2[][] = [];
  let lengthM = 0;
  const T = thicknessM;
  rooms.forEach((room, i) => {
    const c = room.plan.corners;
    const n = c.length;
    if (n < 3) return;
    const walls = c.map((a, w) => {
      const b = c[(w + 1) % n];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const along: Vec2 = length > 1e-6 ? [(b[0] - a[0]) / length, (b[1] - a[1]) / length] : [1, 0];
      const covers = coversOf(rooms, i, w, cfg);
      const openings = room.plan.openings.filter((o) => o.wall === w).map((o): [number, number] => [o.fromM, o.toM]);
      const stretches = without(
        0,
        length,
        covers.map((cv): [number, number] => [cv.from, cv.to]),
      );
      lengthM += stretches.reduce((sum, [u0, u1]) => sum + u1 - u0, 0);
      return { a, length, along, out: inward(room.plan, w).map((v) => -v) as Vec2, covers, openings, stretches };
    });
    const near = (x: number, y: number) => Math.abs(x - y) < 0.005;
    const strip = (a: Vec2, along: Vec2, out: Vec2, u0: number, u1: number): Vec2[] => {
      const p0: Vec2 = [a[0] + along[0] * u0, a[1] + along[1] * u0];
      const p1: Vec2 = [a[0] + along[0] * u1, a[1] + along[1] * u1];
      return [p0, p1, [p1[0] + out[0] * T, p1[1] + out[1] * T], [p0[0] + out[0] * T, p0[1] + out[1] * T]];
    };
    for (const w of walls) {
      for (const [u0, u1] of w.stretches) {
        for (const [v0, v1] of without(u0, u1, w.openings)) pieces.push(strip(w.a, w.along, w.out, v0, v1));
      }
    }
    // Each corner: wall p ends there, wall k starts there.
    for (let k = 0; k < n; k++) {
      const p = walls[(k - 1 + n) % n];
      const q = walls[k];
      const corner = c[k];
      // Convex seen from outside: the next wall turns towards the room.
      if (dot(q.along, p.out) >= -1e-6) continue;
      const endsOuter =
        p.stretches.some(([, u1]) => near(u1, p.length)) &&
        !p.openings.some(([, o1]) => near(o1, p.length) || o1 > p.length);
      const startsOuter = q.stretches.some(([u0]) => near(u0, 0)) && !q.openings.some(([o0]) => o0 <= 0.005);
      if (endsOuter && startsOuter) {
        const d = 1 + dot(p.out, q.out);
        const tip: Vec2 =
          d > 0.3
            ? [corner[0] + (T * (p.out[0] + q.out[0])) / d, corner[1] + (T * (p.out[1] + q.out[1])) / d]
            : [corner[0] + T * (p.out[0] + q.out[0]), corner[1] + T * (p.out[1] + q.out[1])];
        pieces.push([
          corner,
          [corner[0] + p.out[0] * T, corner[1] + p.out[1] * T],
          tip,
          [corner[0] + q.out[0] * T, corner[1] + q.out[1] * T],
        ]);
      } else if (endsOuter) {
        // Wall k is a wall between rooms from this corner: run on across its thickness (beyond its face).
        const cover = q.covers.find((cv) => cv.from <= 0.005);
        if (cover && cover.gapM > 0) pieces.push(strip(corner, q.out, p.out, 0, cover.gapM));
      } else if (startsOuter) {
        const cover = p.covers.find((cv) => near(cv.to, p.length));
        if (cover && cover.gapM > 0) pieces.push(strip(corner, p.out, q.out, 0, cover.gapM));
      }
    }
  });
  return { thicknessM, lengthM: round(lengthM, 2), pieces };
}

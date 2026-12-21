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

/** A plan's corners on its floor: as drawn when it has no placement. */
export function placedCorners(plan: FloorPlan): Vec2[] {
  const p = plan.placement;
  if (!p) return plan.corners.map(([x, y]): Vec2 => [x, y]);
  const [c, s] = [Math.cos(p.angle), Math.sin(p.angle)];
  return plan.corners.map(([x, y]): Vec2 => [round(x * c - y * s + p.x, 4), round(x * s + y * c + p.y, 4)]);
}

/**
 * The plan moved onto its floor. Openings are kept along their walls, which turning and moving
 * the plan does not change; the placement itself is dropped (the corners now include it).
 */
export function placedPlan(plan: FloorPlan): FloorPlan {
  const moved: FloorPlan = { ...plan, corners: placedCorners(plan) };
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
  const area = rooms.reduce((sum, r) => sum + Math.abs(signedArea(r.plan.corners)), 0);
  return {
    rooms: rooms.length,
    areaM2: Math.round(area * 100) / 100,
    lengthCm: Math.round(span(0) * 100),
    widthCm: Math.round(span(1) * 100),
    overlapping,
  };
}

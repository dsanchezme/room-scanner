import { cameraCenter, type ArPlace } from './ar';
import type { Vec2 } from './floor-plan';
import type { MessageKey } from './i18n';

/**
 * A whole floor walked in one go with AR (`views/floor-walk.ts`): the user walks from room to
 * room without closing the camera, says which room they are in with one tap, and photos are taken
 * by themselves as in a single room's walk (`walk.ts`). Every photo goes to the room in progress,
 * so each room ends up a space of its own, all in the same AR session's space. Pure: the walk's
 * numbers (time, meters, the route for the small map) and the room names, unit tested.
 */

export const FLOOR_WALK = {
  /** The route keeps a point each time the phone has moved this far (meters). */
  routeStepM: 0.2,
  /** A move longer than this between two frames is the tracking jumping, not walking (meters). */
  maxStepM: 1,
  /** A gap between frames longer than this (the app in the background) does not count as time (ms). */
  maxGapMs: 1000,
  /** Margin round the route in the small map, as a share of its size. */
  mapPad: 0.12,
  /** The small map shows at least this many meters across, so a few steps do not fill it. */
  mapMinM: 4,
};

/** Room names offered with one tap (their message keys); any other name can be typed. */
export const ROOM_NAMES = [
  'floorWalk.name.living',
  'floorWalk.name.dining',
  'floorWalk.name.kitchen',
  'floorWalk.name.bedroom',
  'floorWalk.name.bathroom',
  'floorWalk.name.hallway',
  'floorWalk.name.laundry',
  'floorWalk.name.study',
] as const satisfies readonly MessageKey[];

/** A name not yet taken on the floor: the name itself, else with the first free number after it. */
export function freeName(name: string, taken: readonly string[]): string {
  const clean = name.trim();
  const used = new Set(taken.map((n) => n.trim().toLocaleLowerCase()));
  if (!used.has(clean.toLocaleLowerCase())) return clean;
  for (let n = 2; ; n++) {
    const candidate = `${clean} ${n}`;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

/** A point of the route, with the room it was walked in (its index in the walk, or -1 before any). */
export interface RoutePoint {
  at: Vec2;
  room: number;
}

/**
 * What the walk has done so far: time spent walking (paused time left out), meters walked, and
 * the route seen from above. Fed with every tracked frame; frames while paused, after a long gap
 * or with the tracking jumping move the route on without counting.
 */
export class WalkTally {
  seconds = 0;
  meters = 0;
  readonly route: RoutePoint[] = [];
  private last: { at: Vec2; time: number } | null = null;

  constructor(private readonly cfg = FLOOR_WALK) {}

  /** A tracked frame: where the phone is, when (ms), in which room, and whether the walk is paused. */
  add(place: ArPlace, timeMs: number, room: number, paused: boolean) {
    const c = cameraCenter(place);
    const at: Vec2 = [c[0], c[2]];
    const last = this.last;
    this.last = { at, time: timeMs };
    if (!last) {
      if (!paused) this.route.push({ at, room });
      return;
    }
    const gap = timeMs - last.time;
    const step = Math.hypot(at[0] - last.at[0], at[1] - last.at[1]);
    if (paused || gap <= 0 || gap > this.cfg.maxGapMs) return;
    this.seconds += gap / 1000;
    if (step <= this.cfg.maxStepM) this.meters += step;
    const end = this.route[this.route.length - 1];
    if (!end || end.room !== room || Math.hypot(at[0] - end.at[0], at[1] - end.at[1]) >= this.cfg.routeStepM) {
      this.route.push({ at, room });
    }
  }
}

/** Minutes and seconds, as 7:07. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * How to fit the route and the phone in a square map `size` wide (pixels), centered on them: a
 * function from the plan (x, z) to the map. At least `mapMinM` across, so it does not zoom in on
 * a few steps; north is the session's −Z, up.
 */
export function mapView(points: readonly Vec2[], size: number, cfg = FLOOR_WALK): (p: Vec2) => Vec2 {
  if (!points.length) return () => [size / 2, size / 2];
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const span = Math.max(x1 - x0, z1 - z0, cfg.mapMinM);
  const scale = (size * (1 - 2 * cfg.mapPad)) / span;
  const [mx, mz] = [(x0 + x1) / 2, (z0 + z1) / 2];
  return (p) => [size / 2 + (p[0] - mx) * scale, size / 2 + (p[1] - mz) * scale];
}

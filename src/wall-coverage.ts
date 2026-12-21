import { cameraCenter, type ArPlace } from './ar';
import type { Vec3 } from './hull';
import { screenPoint } from './floor-plan';
import { heightOver } from './room-mesh';
import type { SessionTrace } from './room-trace';

/**
 * Which parts of a traced room the photos of its walk have seen: each wall, the floor and the
 * ceiling as a grid of small cells, each counting the photos that saw it well. A walk that
 * began with a trace (`plan-trace.ts`) knows its walls before the first photo, so it can say
 * which wall still needs photos and show it on a small plan, instead of counting the directions
 * the phone pointed in (`WalkCoverage` in `walk.ts`, still used without a trace), which cannot
 * say where to go.
 *
 * A cell is seen by a photo when it is inside the picture, in front of the camera and within
 * reach, faced at a fair angle (a wall seen edge on shows little), and no other wall stands in
 * between (L-shaped rooms). Furniture is not known and is not counted as hiding anything. Pure,
 * so every rule is unit tested.
 */

export const COVER = {
  /** Wall cells (meters): small enough that a missed strip shows. */
  wallCellM: 0.25,
  /** Floor and ceiling cells (meters). */
  flatCellM: 0.5,
  /** Further than this (meters) a photo shows too little of a surface. */
  maxRangeM: 6,
  /** …and nearer than this it is a blur. */
  minRangeM: 0.3,
  /** A wall faced further off than this from straight on (degrees) is seen too edge on. */
  wallMaxDeg: 65,
  /**
   * Floor and ceiling count only when faced within this (degrees from straight on). A phone held
   * level sees them only at a glancing angle near the picture's edge, too stretched for the
   * floor's tile or plank pattern and the ceiling's white; within 55° the user has to tilt the
   * phone down and up, as the walk then asks.
   */
  flatMaxDeg: 55,
  /** Cells at the very edge of a picture are left out (share of its width and height). */
  edgeMargin: 0.03,
  /** Photos a wall cell needs: two, so its color and the points on it come from more than one view. */
  wallViews: 2,
  flatViews: 1,
  /** Shares of cells needed: almost all of each wall, half the floor, a third of the ceiling. */
  wallNeed: 0.8,
  floorNeed: 0.5,
  ceilingNeed: 0.3,
  /** Height assumed for the cells when the trace has none (meters): only for counting what is seen. */
  assumedHeightM: 2.5,
} as const;

/** A part of the room: one of its walls (wall i from corner i to the next), its floor, or its ceiling. */
export type CoverTarget = { kind: 'wall'; wall: number } | { kind: 'floor' } | { kind: 'ceiling' };

interface Surface {
  target: CoverTarget;
  /** Facing into the room. */
  normal: Vec3;
  cells: Vec3[];
  seen: Uint8Array;
  views: number;
  need: number;
  maxCos: number;
}

/** How a part is doing, for the small plan: still to see, partly seen, or seen enough. */
export type CoverState = 'todo' | 'partly' | 'done';

export class RoomCoverage {
  private readonly surfaces: Surface[] = [];
  /** Wall ends seen from above, [x, z], for the in-between test. */
  private readonly walls: [number, number, number, number][] = [];

  /**
   * The parts of a traced room. Outdoor spaces have no ceiling. Null when the trace is not a
   * room (fewer than three corners).
   */
  static of(trace: SessionTrace, outdoor: boolean, cfg = COVER): RoomCoverage | null {
    return trace.corners.length >= 3 ? new RoomCoverage(trace, outdoor, cfg) : null;
  }

  private constructor(
    trace: SessionTrace,
    outdoor: boolean,
    private readonly cfg: typeof COVER,
  ) {
    const corners = trace.corners;
    const n = corners.length;
    const floorY = trace.floorY;
    const height = trace.heightM ?? cfg.assumedHeightM;
    // A sloping ceiling: each wall as high as the ceiling over its two ends.
    const sloped = trace.cornerHeightsM?.length === n ? trace.cornerHeightsM : null;
    const topOf = (i: number, share: number) =>
      sloped ? sloped[i] + share * (sloped[(i + 1) % n] - sloped[i]) : height;
    // Counter-clockwise seen from above (positive area in x, z): the room is on the left of each wall.
    let area = 0;
    for (let i = 0; i < n; i++) {
      const [a, b] = [corners[i], corners[(i + 1) % n]];
      area += a[0] * b[2] - b[0] * a[2];
    }
    const inward = area > 0 ? 1 : -1;
    const wallCos = Math.cos((cfg.wallMaxDeg * Math.PI) / 180);
    const flatCos = Math.cos((cfg.flatMaxDeg * Math.PI) / 180);
    for (let i = 0; i < n; i++) {
      const [a, b] = [corners[i], corners[(i + 1) % n]];
      this.walls.push([a[0], a[2], b[0], b[2]]);
      const length = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (length < 1e-6) continue;
      const [ux, uz] = [(b[0] - a[0]) / length, (b[2] - a[2]) / length];
      const normal: Vec3 = [-uz * inward, 0, ux * inward];
      const cells: Vec3[] = [];
      // A centimeter into the room, so the wall itself is never "in between".
      const [ix, iz] = [normal[0] * 0.01, normal[2] * 0.01];
      for (const s of steps(length, cfg.wallCellM)) {
        const top = topOf(i, s / length);
        for (const h of steps(top, cfg.wallCellM)) {
          cells.push([a[0] + ux * s + ix, floorY + h, a[2] + uz * s + iz]);
        }
      }
      this.addSurface({ kind: 'wall', wall: i }, normal, cells, cfg.wallViews, cfg.wallNeed, wallCos);
    }
    const inside = flatCells(corners, cfg.flatCellM);
    this.addSurface(
      { kind: 'floor' },
      [0, 1, 0],
      inside.map(([x, z]): Vec3 => [x, floorY, z]),
      cfg.flatViews,
      cfg.floorNeed,
      flatCos,
    );
    // A translucent roof is the sky's light: photos of it show nothing of the room.
    if (!outdoor && trace.ceiling !== 'translucent') {
      const ceilingAt = sloped
        ? heightOver(
            corners.map((c): [number, number] => [c[0], c[2]]),
            sloped,
          )
        : () => height;
      this.addSurface(
        { kind: 'ceiling' },
        [0, -1, 0],
        inside.map(([x, z]): Vec3 => [x, floorY + ceilingAt(x, z), z]),
        cfg.flatViews,
        cfg.ceilingNeed,
        flatCos,
      );
    }
  }

  private addSurface(target: CoverTarget, normal: Vec3, cells: Vec3[], views: number, need: number, maxCos: number) {
    if (!cells.length) return;
    this.surfaces.push({ target, normal, cells, seen: new Uint8Array(cells.length), views, need, maxCos });
  }

  /** Counts what a photo taken from `place` sees. */
  add(place: ArPlace) {
    const camera = cameraCenter(place);
    const { cfg } = this;
    for (const surface of this.surfaces) {
      const own = surface.target.kind === 'wall' ? surface.target.wall : -1;
      surface.cells.forEach((cell, k) => {
        if (surface.seen[k] >= surface.views) return;
        const v: Vec3 = [cell[0] - camera[0], cell[1] - camera[1], cell[2] - camera[2]];
        const distance = Math.hypot(v[0], v[1], v[2]);
        if (distance < cfg.minRangeM || distance > cfg.maxRangeM) return;
        const facing = -(v[0] * surface.normal[0] + v[1] * surface.normal[1] + v[2] * surface.normal[2]) / distance;
        if (facing < surface.maxCos) return;
        const at = screenPoint(place, cell);
        const m = cfg.edgeMargin;
        if (!at || at.x < m || at.x > 1 - m || at.y < m || at.y > 1 - m) return;
        if (this.blocked(camera, cell, own)) return;
        surface.seen[k]++;
      });
    }
  }

  /** Whether a wall other than `own` stands between the camera and a cell, seen from above. */
  private blocked(camera: Vec3, cell: Vec3, own: number): boolean {
    const [px, pz, qx, qz] = [camera[0], camera[2], cell[0], cell[2]];
    return this.walls.some(([ax, az, bx, bz], i) => i !== own && segmentsCross(px, pz, qx, qz, ax, az, bx, bz));
  }

  /** The parts of the room, walls first in their order, then the floor and the ceiling. */
  targets(): CoverTarget[] {
    return this.surfaces.map((s) => s.target);
  }

  /** Share of a part's cells seen by enough photos (0–1); 0 for a part the room does not have. */
  share(target: CoverTarget): number {
    const s = this.find(target);
    if (!s) return 0;
    let done = 0;
    for (const count of s.seen) if (count >= s.views) done++;
    return done / s.cells.length;
  }

  /** How a part is doing, for coloring it. */
  state(target: CoverTarget): CoverState {
    const s = this.find(target);
    if (!s) return 'todo';
    const share = this.share(target);
    return share >= s.need ? 'done' : share >= s.need / 3 ? 'partly' : 'todo';
  }

  /**
   * Overall progress (0–1): the walls count twice the floor and the ceiling together, each wall by
   * its size, every part up to what it needs.
   */
  progress(): number {
    let walls = 0;
    let wallCells = 0;
    let rest = 0;
    let restParts = 0;
    for (const s of this.surfaces) {
      const part = Math.min(1, this.share(s.target) / s.need);
      if (s.target.kind === 'wall') {
        walls += part * s.cells.length;
        wallCells += s.cells.length;
      } else {
        rest += part;
        restParts++;
      }
    }
    const wallPart = wallCells ? walls / wallCells : 1;
    return restParts ? (2 * wallPart + rest / restParts) / 3 : wallPart;
  }

  /** The part that most needs photos: the least-seen wall short of what it needs, then the floor, then the ceiling. */
  missing(): CoverTarget | null {
    let worst: { target: CoverTarget; share: number } | null = null;
    for (const s of this.surfaces) {
      if (s.target.kind !== 'wall') continue;
      const share = this.share(s.target);
      if (share < s.need && (!worst || share < worst.share)) worst = { target: s.target, share };
    }
    if (worst) return worst.target;
    for (const kind of ['floor', 'ceiling'] as const) {
      const s = this.find({ kind });
      if (s && this.share(s.target) < s.need) return s.target;
    }
    return null;
  }

  private find(target: CoverTarget): Surface | undefined {
    return this.surfaces.find(
      (s) =>
        s.target.kind === target.kind &&
        (target.kind !== 'wall' || (s.target.kind === 'wall' && s.target.wall === target.wall)),
    );
  }
}

/** Centers of cells of `size` along a length: at least one. */
function steps(length: number, size: number): number[] {
  const count = Math.max(1, Math.round(length / size));
  return Array.from({ length: count }, (_, i) => ((i + 0.5) * length) / count);
}

/** Centers [x, z] of a grid of cells of `size` inside the outline (`corners`, seen from above). */
export function flatCells(corners: readonly Vec3[], size: number): [number, number][] {
  const xs = corners.map((c) => c[0]);
  const zs = corners.map((c) => c[2]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const cells: [number, number][] = [];
  for (let x = x0 + size / 2; x < x1; x += size) {
    for (let z = z0 + size / 2; z < z1; z += size) if (insideOutline(corners, x, z)) cells.push([x, z]);
  }
  return cells;
}

/** Whether a point [x, z] lies inside the outline seen from above (even-odd rule). */
export function insideOutline(corners: readonly Vec3[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
    const [a, b] = [corners[i], corners[j]];
    if (a[2] > z !== b[2] > z && x < ((b[0] - a[0]) * (z - a[2])) / (b[2] - a[2]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Whether segment p→q crosses segment a→b, ends not counted. */
function segmentsCross(
  px: number,
  pz: number,
  qx: number,
  qz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): boolean {
  const [rx, rz, sx, sz] = [qx - px, qz - pz, bx - ax, bz - az];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return false;
  const t = ((ax - px) * sz - (az - pz) * sx) / den;
  const u = ((ax - px) * rz - (az - pz) * rx) / den;
  const eps = 1e-6;
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps;
}

/**
 * Fits an outline seen from above (session x, z) into a box of `width` × `height` pixels with
 * `pad` around it, keeping its proportions: x to the right, z down, as on the plan
 * (`floor-plan.ts`). Gives the pixel of a point [x, z].
 */
export function mapFit(
  corners: readonly Vec3[],
  width: number,
  height: number,
  pad: number,
): (x: number, z: number) => [number, number] {
  const xs = corners.map((c) => c[0]);
  const zs = corners.map((c) => c[2]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const scale = Math.min((width - 2 * pad) / Math.max(x1 - x0, 1e-6), (height - 2 * pad) / Math.max(z1 - z0, 1e-6));
  const [ox, oz] = [(width - (x1 - x0) * scale) / 2, (height - (z1 - z0) * scale) / 2];
  return (x, z) => [ox + (x - x0) * scale, oz + (z - z0) * scale];
}

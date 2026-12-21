import type { Vec3 } from './hull';
import type { ModelBox } from './model-format';
import { insidePolygon } from './room-texture';

/**
 * Furniture and other large objects of a room walked with AR, as boxes (model frame: meters,
 * floor at y = 0, outline counter-clockwise). Pure, so every rule is unit tested.
 *
 * Two kinds of evidence, both from the walk:
 * - _Tops_: level surfaces the AR tracking hit above the floor (a table, a bed, a sofa's seat).
 *   Hits facing up, binned on a 5 cm grid; neighbouring cells at about one height are a patch.
 * - _Columns_: the room's triangulated points (`room-points.ts`) between the floor and the
 *   ceiling, away from the walls, binned on a 10 cm grid; cells holding a few points, joined to
 *   their neighbours, are a patch. They find what has no level top the tracking hit: a wardrobe,
 *   a fridge, a chair's back. Its height is the patch's 90th percentile, so a stray point does
 *   not raise it.
 *
 * Patches that overlap are one object (a sofa's seat and its back, a table seen from its top and
 * its legs), and each object's box is turned to the room's walls, which most furniture stands
 * square to: of the walls' directions, the one giving the smallest footprint. A tall, thin patch
 * close to a wall is the front of something standing against it (the tracking sees a wardrobe's
 * doors, not its back), so its box is run back to the wall. Every size is ESTIMATED.
 */

export const OBJECTS = {
  /** Grid of the tops (meters). */
  topCell: 0.05,
  /** A top is a level surface between these heights (meters)… */
  topLow: 0.25,
  topHigh: 1.3,
  /** …and patches of it within this much of one height (meters) are one surface. */
  topStep: 0.08,
  /** Grid of the columns (meters). */
  columnCell: 0.1,
  /** Points this far above the floor and below the ceiling (meters) can be an object's. */
  columnLow: 0.15,
  ceilingGap: 0.15,
  /** A column cell is occupied with this many points… */
  columnPoints: 3,
  /** …and a patch of them is an object with this many points in all. */
  patchPoints: 30,
  /** Evidence this close to a wall (meters) is the wall's (a picture, a skirting board). */
  wallMargin: 0.15,
  /** Patches overlapping by this share of the smaller one are one object. */
  mergeShare: 0.3,
  /** A patch's height is this share of its columns' tops from the lowest: high, without a stray column. */
  topShare: 0.9,
  /** Of many samples, this share each way is left out of a box's sides. */
  edgeShare: 0.01,
  /** Least footprint of an object (square meters): smaller is a lamp, a plant, noise. */
  minArea: 0.08,
  /** A patch at least this high and thinner than `thinM`, with a wall within `toWallM` behind it… */
  tallM: 1.2,
  thinM: 0.35,
  toWallM: 0.9,
  /** Most boxes kept, the largest first. */
  maxObjects: 16,
};

type Outline = readonly (readonly [number, number])[];

/** Evidence of a room's objects, in the model frame. */
export interface ObjectEvidence {
  /** AR hits on surfaces, with their normals. */
  tops: readonly { p: Vec3; n: Vec3 }[];
  /** Triangulated points (x, y, z, …); may be empty. */
  points: Float32Array;
  outline: Outline;
  /** Floor to ceiling (meters): points above it, less a gap, are the ceiling's. */
  heightM: number;
}

/**
 * A patch of floor something stands on: its 5 cm cells (x, z keys), for telling patches that
 * overlap; the evidence seen from above (x, z), for its box; and its height.
 */
interface Patch {
  cells: Set<number>;
  samples: [number, number][];
  height: number;
}

const CELL = 0.05;
const key = (i: number, j: number) => i * 100003 + j;
const unkey = (k: number): [number, number] => {
  const i = Math.round(k / 100003);
  return [i, k - i * 100003];
};

/** Whether a point is inside the room and clear of its walls. */
function clearOfWalls(x: number, z: number, outline: Outline, margin: number): boolean {
  if (!insidePolygon(x, z, outline)) return false;
  return [
    [margin, 0],
    [-margin, 0],
    [0, margin],
    [0, -margin],
  ].every(([dx, dz]) => insidePolygon(x + dx, z + dz, outline));
}

/** Groups occupied grid cells into 8-connected patches (`reach` cells around each). */
function groupCells<T>(cells: Map<number, T>, joins: (a: T, b: T) => boolean, reach: number): number[][] {
  const seen = new Set<number>();
  const groups: number[][] = [];
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const group: number[] = [];
    const queue = [start];
    while (queue.length) {
      const c = queue.pop()!;
      group.push(c);
      const [i, j] = unkey(c);
      for (let di = -reach; di <= reach; di++) {
        for (let dj = -reach; dj <= reach; dj++) {
          const m = key(i + di, j + dj);
          if (seen.has(m) || !cells.has(m) || !joins(cells.get(start)!, cells.get(m)!)) continue;
          seen.add(m);
          queue.push(m);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

const median = (v: readonly number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
const percentile = (v: readonly number[], q: number) =>
  [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))];

/** Level surfaces hit above the floor, as patches. */
export function topPatches(evidence: ObjectEvidence, cfg = OBJECTS): Patch[] {
  const cells = new Map<number, Vec3[]>();
  for (const { p, n } of evidence.tops) {
    if (n[1] < 0.85 || p[1] < cfg.topLow || p[1] > cfg.topHigh) continue;
    if (!clearOfWalls(p[0], p[2], evidence.outline, cfg.wallMargin)) continue;
    const k = key(Math.floor(p[0] / CELL), Math.floor(p[2] / CELL));
    cells.set(k, [...(cells.get(k) ?? []), p]);
  }
  const levels = new Map([...cells].map(([k, v]) => [k, median(v.map((p) => p[1]))]));
  return groupCells(levels, (a, b) => Math.abs(a - b) <= cfg.topStep, 2).map((group) => {
    const hits = group.flatMap((c) => cells.get(c)!);
    return {
      cells: new Set(group),
      samples: hits.map((p): [number, number] => [p[0], p[2]]),
      height: median(hits.map((p) => p[1])),
    };
  });
}

/**
 * How high the columns of a patch reach. A column's top is its `columnPoints`-th highest point,
 * so a stray point or two from a bad match does not lift it; the patch's top is high among its
 * columns' tops (`topShare`), so a sofa's back counts and not a column lifted by noise.
 */
function columnsTop(columns: readonly (readonly Vec3[])[], cfg = OBJECTS): number {
  const tops = columns.map((pts) => {
    const ys = pts.map((p) => p[1]).sort((a, b) => b - a);
    return ys[Math.min(cfg.columnPoints, ys.length) - 1];
  });
  return percentile(tops, cfg.topShare);
}

/** Columns of triangulated points between floor and ceiling, as patches. */
export function columnPatches(evidence: ObjectEvidence, cfg = OBJECTS): Patch[] {
  const top = evidence.heightM - cfg.ceilingGap;
  const columns = new Map<number, Vec3[]>();
  const { points } = evidence;
  for (let i = 0; i + 2 < points.length; i += 3) {
    const [x, y, z] = [points[i], points[i + 1], points[i + 2]];
    if (!(y >= cfg.columnLow && y <= top) || !clearOfWalls(x, z, evidence.outline, cfg.wallMargin)) continue;
    const k = key(Math.floor(x / cfg.columnCell), Math.floor(z / cfg.columnCell));
    columns.set(k, [...(columns.get(k) ?? []), [x, y, z]]);
  }
  const occupied = new Map([...columns].filter(([, ys]) => ys.length >= cfg.columnPoints));
  const ratio = Math.round(cfg.columnCell / CELL);
  return groupCells(occupied, () => true, 1).flatMap((group) => {
    const found = group.flatMap((c) => occupied.get(c)!);
    if (found.length < cfg.patchPoints) return [];
    // Each 10 cm column covers four 5 cm cells of the common grid.
    const cells = new Set<number>();
    for (const c of group) {
      const [i, j] = unkey(c);
      for (let a = 0; a < ratio; a++) for (let b = 0; b < ratio; b++) cells.add(key(i * ratio + a, j * ratio + b));
    }
    return [
      {
        cells,
        samples: found.map((p): [number, number] => [p[0], p[2]]),
        height: columnsTop(
          group.map((c) => occupied.get(c)!),
          cfg,
        ),
      },
    ];
  });
}

/** Patches overlapping by `mergeShare` of the smaller one (each grown by a cell) become one, as high as the highest. */
export function mergePatches(patches: readonly Patch[], cfg = OBJECTS): Patch[] {
  const grown = (p: Patch) => {
    const out = new Set<number>();
    for (const c of p.cells) {
      const [i, j] = unkey(c);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) out.add(key(i + di, j + dj));
    }
    return out;
  };
  let list = patches.map((p) => ({ cells: new Set(p.cells), samples: p.samples, height: p.height }));
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let a = 0; a < list.length; a++) {
      const around = grown(list[a]);
      for (let b = a + 1; b < list.length; b++) {
        let shared = 0;
        for (const c of list[b].cells) if (around.has(c)) shared++;
        if (shared < cfg.mergeShare * Math.min(list[a].cells.size, list[b].cells.size)) continue;
        const merged = {
          cells: new Set([...list[a].cells, ...list[b].cells]),
          samples: [...list[a].samples, ...list[b].samples],
          height: Math.max(list[a].height, list[b].height),
        };
        list = [...list.filter((_, k) => k !== a && k !== b), merged];
        changed = true;
        break outer;
      }
    }
  }
  return list;
}

/** The directions of the room's walls, folded into a quarter turn (radians, 0 ≤ θ < π/2). */
export function wallTurns(outline: Outline): number[] {
  const turns: number[] = [];
  outline.forEach((a, k) => {
    const b = outline[(k + 1) % outline.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.3) return;
    const q = Math.PI / 2;
    const theta = ((Math.atan2(b[1] - a[1], b[0] - a[0]) % q) + q) % q;
    if (!turns.some((t) => Math.abs(t - theta) < 0.02 || Math.abs(t - theta) > q - 0.02)) turns.push(theta);
  });
  return turns.length ? turns : [0];
}

/** The box round a patch, turned to whichever wall direction fits it tightest. */
function boxOf(patch: Patch, turns: readonly number[], cfg = OBJECTS): Omit<ModelBox, 'id'> {
  let best: { area: number; theta: number; u0: number; u1: number; v0: number; v1: number } | null = null;
  // Many samples: the outermost 1 % each way are left out, so a stray point does not widen the box.
  const trim = patch.samples.length >= 50 ? cfg.edgeShare : 0;
  for (const theta of turns) {
    const [c, s] = [Math.cos(theta), Math.sin(theta)];
    const us = patch.samples.map(([x, z]) => x * c + z * s);
    const vs = patch.samples.map(([x, z]) => -x * s + z * c);
    // Evidence is a few centimeters apart: half a cell each side reaches the object's edge.
    const pad = CELL / 2;
    const [u0, u1] = [percentile(us, trim) - pad, percentile(us, 1 - trim) + pad];
    const [v0, v1] = [percentile(vs, trim) - pad, percentile(vs, 1 - trim) + pad];
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area - 1e-9) best = { area, theta, u0, u1, v0, v1 };
  }
  const { theta, u0, u1, v0, v1 } = best!;
  const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
  const [c, s] = [Math.cos(theta), Math.sin(theta)];
  return {
    label: '',
    x: round(u * c - v * s),
    z: round(u * s + v * c),
    sx: round(u1 - u0),
    sy: round(patch.height),
    sz: round(v1 - v0),
    yawDeg: round((theta * 180) / Math.PI),
    status: 'ESTIMATED',
    source: 'detected',
  };
}

const round = (v: number) => Math.round(v * 100) / 100;

/**
 * A tall, thin box near a wall that runs along it is the front of something standing against
 * that wall: its thin side is run back to the wall (less the margin the evidence kept clear of).
 */
export function backToWall(box: Omit<ModelBox, 'id'>, outline: Outline, cfg = OBJECTS): Omit<ModelBox, 'id'> {
  if (box.sy < cfg.tallM || Math.min(box.sx, box.sz) >= cfg.thinM) return box;
  const theta = (box.yawDeg * Math.PI) / 180;
  // The thin side's direction, in the floor plane.
  const thinAlongX = box.sx < box.sz;
  const dir: [number, number] = thinAlongX ? [Math.cos(theta), Math.sin(theta)] : [-Math.sin(theta), Math.cos(theta)];
  const half = (thinAlongX ? box.sx : box.sz) / 2;
  // How far from the box's middle, each way along the thin side, the outline is.
  const reach = (sign: number) => {
    let nearest = Infinity;
    outline.forEach((a, k) => {
      const b = outline[(k + 1) % outline.length];
      const [ex, ez] = [b[0] - a[0], b[1] - a[1]];
      const den = sign * dir[0] * ez - sign * dir[1] * ex;
      if (Math.abs(den) < 1e-9) return;
      const [rx, rz] = [a[0] - box.x, a[1] - box.z];
      const t = (rx * ez - rz * ex) / den;
      const s = (rx * dir[1] * sign - rz * dir[0] * sign) / den;
      if (t > 0 && s >= 0 && s <= 1) nearest = Math.min(nearest, t);
    });
    return nearest;
  };
  const [ahead, behind] = [reach(1), reach(-1)];
  const sign = ahead <= behind ? 1 : -1;
  const gap = Math.min(ahead, behind) - half;
  if (gap > cfg.toWallM || gap <= 0) return box;
  // From the far face to the wall: the box grows by the gap and its middle moves half of it.
  const grown = 2 * half + gap;
  const shift = (gap / 2) * sign;
  return {
    ...box,
    x: round(box.x + dir[0] * shift),
    z: round(box.z + dir[1] * shift),
    ...(thinAlongX ? { sx: round(grown) } : { sz: round(grown) }),
  };
}

/** The room's objects as boxes, the largest first, numbered `obj-1`, `obj-2`… */
export function findObjects(evidence: ObjectEvidence, cfg = OBJECTS): ModelBox[] {
  if (evidence.outline.length < 3) return [];
  const turns = wallTurns(evidence.outline);
  return mergePatches([...topPatches(evidence, cfg), ...columnPatches(evidence, cfg)], cfg)
    .map((patch) => backToWall(boxOf(patch, turns, cfg), evidence.outline, cfg))
    .filter((box) => box.sx * box.sz >= cfg.minArea)
    .sort((a, b) => b.sx * b.sz - a.sx * a.sz)
    .slice(0, cfg.maxObjects)
    .map((box, i) => ({ id: `obj-${i + 1}`, ...box }));
}

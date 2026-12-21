import type { ModelResult, OpeningKind, ValueStatus } from './model-format';

/**
 * What the viewer lists about a room's layout: each wall with its length, then each door, arch
 * and window with its size, the wall it is in, (windows) its height above the floor and (arches)
 * whether its top is round. Pure, so the screen only draws it.
 */

export type LayoutRow =
  | { kind: 'wall'; n: number; lengthCm: number | null; status: ValueStatus }
  | {
      kind: OpeningKind;
      /** Its number among its kind (Door 1, Door 2…). */
      n: number;
      /** Number of the wall it is in. */
      wall: number;
      widthCm: number | null;
      /** To its highest point: for a round top, the crown. */
      heightCm: number | null;
      /** Windows: height of the bottom above the floor, centimeters. */
      bottomCm: number | null;
      /** Arches: whether the top is round (semicircular or segmental). */
      round: boolean;
      status: ValueStatus;
      /** Found with little certainty: the user should check it. */
      unsure: boolean;
    };

/** Openings less sure than this are marked to check (as `openingsUnsure` in `room-model.ts`). */
export const SURE = 0.6;

/** The order kinds of opening are listed in: those you walk through first. */
const KIND_ORDER: Record<OpeningKind, number> = { door: 0, arch: 1, window: 2 };

/** Doors first, then arches, then windows, each in the order of the walls and along them. */
function sortedOpenings(result: Pick<ModelResult, 'walls' | 'openings'>) {
  const wallNumber = new Map(result.walls.map((w, k) => [w.id, k]));
  return [...result.openings].sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (wallNumber.get(a.wallId) ?? 0) - (wallNumber.get(b.wallId) ?? 0) ||
      a.offset - b.offset,
  );
}

export function layoutRows(result: Pick<ModelResult, 'walls' | 'openings'>): LayoutRow[] {
  const wallNumber = new Map(result.walls.map((w, k) => [w.id, k + 1]));
  const rows: LayoutRow[] = result.walls.map((w, k) => ({
    kind: 'wall',
    n: k + 1,
    lengthCm: w.length.valueCm,
    status: w.length.status,
  }));
  const counts: Record<OpeningKind, number> = { door: 0, window: 0, arch: 0 };
  for (const o of sortedOpenings(result)) {
    rows.push({
      kind: o.kind,
      n: ++counts[o.kind],
      wall: wallNumber.get(o.wallId) ?? 0,
      widthCm: o.width.valueCm,
      heightCm: o.height.valueCm,
      bottomCm: o.kind === 'window' ? Math.round(o.bottom * 100) : null,
      round: o.kind === 'arch' && o.top === 'round',
      status: o.width.status === 'MEASURED' && o.height.status === 'MEASURED' ? 'MEASURED' : o.width.status,
      unsure: o.confidence < SURE,
    });
  }
  return rows;
}

/** A straight piece of the floor plan, in model meters (x, z). */
export interface PlanSegment {
  kind: 'wall' | OpeningKind;
  a: [number, number];
  b: [number, number];
}

/** An arch's line across its gap in the plan view: dashes this long with gaps this long (meters). */
export const ARCH_DASH = { dash: 0.15, gap: 0.1 } as const;

/**
 * The floor plan as line pieces: each wall with gaps where its doors, windows and arches are, and
 * those openings as their own pieces, so the plan view can draw them in their own colors. An
 * arch is a dashed line (`ARCH_DASH`): it is over the plan's cut, as drawings show it. A column
 * is drawn round, as a wall.
 */
export function planSegments(result: Pick<ModelResult, 'walls' | 'openings' | 'columns'>): PlanSegment[] {
  const segments: PlanSegment[] = [];
  for (const { corners } of result.columns ?? []) {
    corners.forEach((a, k) => segments.push({ kind: 'wall', a, b: corners[(k + 1) % corners.length] }));
  }
  for (const wall of result.walls) {
    const dx = wall.b[0] - wall.a[0];
    const dz = wall.b[1] - wall.a[1];
    const length = Math.hypot(dx, dz);
    if (length <= 0) continue;
    const at = (s: number): [number, number] => [wall.a[0] + (dx * s) / length, wall.a[1] + (dz * s) / length];
    const gaps = result.openings
      .filter((o) => o.wallId === wall.id && o.width.valueCm !== null)
      .map((o) => ({
        kind: o.kind,
        from: Math.max(0, o.offset),
        to: Math.min(length, o.offset + (o.width.valueCm ?? 0) / 100),
      }))
      .filter((g) => g.to > g.from)
      .sort((p, q) => p.from - q.from);
    let start = 0;
    for (const gap of gaps) {
      if (gap.from > start) segments.push({ kind: 'wall', a: at(start), b: at(gap.from) });
      if (gap.kind !== 'arch') segments.push({ kind: gap.kind, a: at(gap.from), b: at(gap.to) });
      else {
        for (let s = gap.from; s < gap.to - 1e-9; s += ARCH_DASH.dash + ARCH_DASH.gap) {
          segments.push({ kind: 'arch', a: at(s), b: at(Math.min(gap.to, s + ARCH_DASH.dash)) });
        }
      }
      start = Math.max(start, gap.to);
    }
    if (start < length) segments.push({ kind: 'wall', a: at(start), b: at(length) });
  }
  return segments;
}

/** A row of the viewer's colors: which part, its name's parts, its color, and how a floor is laid. */
export interface FinishRow {
  /** The part (GLB material name). */
  part: string;
  kind: 'wall' | 'floor' | 'ceiling' | 'column' | OpeningKind;
  /** Walls, columns, doors and windows: their number, as in the layout list; 0 otherwise. */
  n: number;
  /** `#rrggbb`: the user's own when they changed it, else the scan's. */
  color: string;
  /** Whether the user changed it. */
  edited: boolean;
  /** Floors: tiles or planks, with their sizes (centimeters) and status. */
  pattern: { kind: 'tiles' | 'planks'; sizesCm: (number | null)[]; status: ValueStatus } | null;
  /** A ceiling that is a translucent roof. */
  translucent: boolean;
}

/**
 * The colors of a room's parts (phone models), in the order of the layout list: walls, floor,
 * ceiling, columns, doors, windows. `edited` holds the colors the user picked, by part. Empty for
 * models without colors (the PC engine's keep photo textures).
 */
export function finishRows(
  result: Pick<ModelResult, 'walls' | 'openings' | 'finishes' | 'columns'>,
  edited: Readonly<Record<string, string>> = {},
): FinishRow[] {
  const finishes = result.finishes ?? [];
  if (!finishes.length) return [];
  const row = (part: string, kind: FinishRow['kind'], n: number): FinishRow | null => {
    const finish = finishes.find((f) => f.part === part);
    if (!finish) return null;
    const p = finish.pattern;
    return {
      part,
      kind,
      n,
      color: edited[part] ?? finish.color,
      edited: part in edited,
      pattern: p
        ? {
            kind: p.kind,
            sizesCm: p.sizes.map((s) => s.valueCm),
            status: p.sizes.every((s) => s.status === 'MEASURED') ? 'MEASURED' : 'ESTIMATED',
          }
        : null,
      translucent: finish.translucent === true,
    };
  };
  // Openings in the layout list's order, numbered the same way (Door 1, Door 2…).
  const counts: Record<OpeningKind, number> = { door: 0, window: 0, arch: 0 };
  return [
    ...result.walls.map((w, k) => row(w.id, 'wall', k + 1)),
    row('floor', 'floor', 0),
    row('ceiling', 'ceiling', 0),
    ...(result.columns ?? []).map((c, k) => row(c.id, 'column', k + 1)),
    ...sortedOpenings(result).map((o) => row(o.id, o.kind, ++counts[o.kind])),
  ].filter((r): r is FinishRow => r !== null);
}

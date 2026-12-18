import type { ModelResult, OpeningKind, ValueStatus } from './model-format';

/**
 * What the viewer lists about a room's layout: each wall with its length, then each door and
 * window with its size, the wall it is in and (windows) its height above the floor. Pure, so the
 * screen only draws it.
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
      heightCm: number | null;
      /** Windows: height of the bottom above the floor, centimeters. */
      bottomCm: number | null;
      status: ValueStatus;
      /** Found with little certainty: the user should check it. */
      unsure: boolean;
    };

/** Openings less sure than this are marked to check (as `openingsUnsure` in `room-model.ts`). */
export const SURE = 0.6;

export function layoutRows(result: Pick<ModelResult, 'walls' | 'openings'>): LayoutRow[] {
  const wallNumber = new Map(result.walls.map((w, k) => [w.id, k + 1]));
  const rows: LayoutRow[] = result.walls.map((w, k) => ({
    kind: 'wall',
    n: k + 1,
    lengthCm: w.length.valueCm,
    status: w.length.status,
  }));
  const counts: Record<OpeningKind, number> = { door: 0, window: 0 };
  // Doors first, then windows, each in the order of the walls.
  const openings = [...result.openings].sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'door' ? -1 : 1) ||
      (wallNumber.get(a.wallId) ?? 0) - (wallNumber.get(b.wallId) ?? 0) ||
      a.offset - b.offset,
  );
  for (const o of openings) {
    rows.push({
      kind: o.kind,
      n: ++counts[o.kind],
      wall: wallNumber.get(o.wallId) ?? 0,
      widthCm: o.width.valueCm,
      heightCm: o.height.valueCm,
      bottomCm: o.kind === 'window' ? Math.round(o.bottom * 100) : null,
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

/**
 * The floor plan as line pieces: each wall with gaps where its doors and windows are, and those
 * openings as their own pieces, so the plan view can draw them in their own colors.
 */
export function planSegments(result: Pick<ModelResult, 'walls' | 'openings'>): PlanSegment[] {
  const segments: PlanSegment[] = [];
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
      segments.push({ kind: gap.kind, a: at(gap.from), b: at(gap.to) });
      start = Math.max(start, gap.to);
    }
    if (start < length) segments.push({ kind: 'wall', a: at(start), b: at(length) });
  }
  return segments;
}

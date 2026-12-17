import type { ModelBox, ModelResult } from './model-format';

/**
 * Furniture boxes in the viewer: moving, turning, adding and naming them. Pure: boxes in,
 * boxes out, in room coordinates (meters, floor at y = 0). The 3D view only draws them.
 */

/** Footprint half-sizes along X and Z of a box turned by its yaw (axis-aligned bound). */
export function footprint(box: Pick<ModelBox, 'sx' | 'sz' | 'yawDeg'>): { hx: number; hz: number } {
  const rad = (box.yawDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return { hx: (box.sx * c + box.sz * s) / 2, hz: (box.sx * s + box.sz * c) / 2 };
}

/** Axis-aligned bounds of a room outline; null without an outline. */
export function outlineBounds(outline: readonly [number, number][]) {
  if (outline.length < 3) return null;
  const xs = outline.map((p) => p[0]);
  const zs = outline.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/**
 * Puts a box's center at (x, z), kept inside the room's outline so furniture cannot be dragged
 * through a wall. Without an outline, the box goes where it is put.
 */
export function placeBox(box: ModelBox, x: number, z: number, outline: readonly [number, number][]): ModelBox {
  const bounds = outlineBounds(outline);
  if (!bounds) return { ...box, x: round(x), z: round(z) };
  const { hx, hz } = footprint(box);
  const clamp = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  return {
    ...box,
    x: round(clamp(x, bounds.minX + hx, bounds.maxX - hx)),
    z: round(clamp(z, bounds.minZ + hz, bounds.maxZ - hz)),
  };
}

/** Turns a box a quarter turn, then keeps it inside the room. */
export function rotateBox(box: ModelBox, outline: readonly [number, number][]): ModelBox {
  const turned = { ...box, yawDeg: (((box.yawDeg + 90) % 360) + 360) % 360 };
  return placeBox(turned, turned.x, turned.z, outline);
}

/**
 * A new box for the user to place: 1 × 0.5 m, 0.75 m high (about a desk), in the middle of the
 * room. Its sizes are placeholders the user edits, so it is ESTIMATED until measured.
 */
export function newBox(existing: readonly ModelBox[], outline: readonly [number, number][]): ModelBox {
  let n = existing.length + 1;
  const ids = new Set(existing.map((b) => b.id));
  while (ids.has(`user-${n}`)) n++;
  const box: ModelBox = {
    id: `user-${n}`,
    label: '',
    x: 0,
    z: 0,
    sx: 1,
    sy: 0.75,
    sz: 0.5,
    yawDeg: 0,
    status: 'ESTIMATED',
    source: 'user',
  };
  return placeBox(box, 0, 0, outline);
}

/**
 * A box for a scanned object placed in a space: the object's own sizes, in the middle of the
 * room. Sizes are never guessed: if any of the three is still PENDING (the object's model has
 * no scale) there is no box. The box is MEASURED only if all three were taped.
 */
export function boxFromObject(
  objectId: string,
  name: string,
  object: Pick<ModelResult, 'dimensions'>,
  existing: readonly ModelBox[],
  outline: readonly [number, number][],
): ModelBox | null {
  const { length, width, height } = object.dimensions;
  const sizes = [length, width, height];
  if (sizes.some((d) => d.valueCm == null || d.status === 'PENDING')) return null;
  let n = existing.length + 1;
  const ids = new Set(existing.map((b) => b.id));
  while (ids.has(`object-${n}`)) n++;
  const box: ModelBox = {
    id: `object-${n}`,
    label: name.trim(),
    x: 0,
    z: 0,
    sx: length.valueCm! / 100,
    sy: height.valueCm! / 100,
    sz: width.valueCm! / 100,
    yawDeg: 0,
    status: sizes.every((d) => d.status === 'MEASURED') ? 'MEASURED' : 'ESTIMATED',
    source: 'user',
    objectId,
  };
  return placeBox(box, 0, 0, outline);
}

/** The name to show: the user's label, or "Object N" by position in the list. */
export function boxName(box: ModelBox, index: number, numbered: (n: number) => string): string {
  return box.label.trim() || numbered(index + 1);
}

/** Size in whole centimeters, for labels: X × Z footprint and Y height. */
export function sizeCm(box: Pick<ModelBox, 'sx' | 'sy' | 'sz'>) {
  return { x: Math.round(box.sx * 100), y: Math.round(box.sy * 100), z: Math.round(box.sz * 100) };
}

/** Replaces one box in a list by id. */
export const replaceBox = (boxes: readonly ModelBox[], next: ModelBox) =>
  boxes.map((b) => (b.id === next.id ? next : b));

const round = (v: number) => Math.round(v * 1000) / 1000;

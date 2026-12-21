/**
 * What the boxes in a space are, and the layers they are shown on.
 *
 * A detected box is only a size and a place, so its kind is a guess from its size: a bed is low
 * and as long as a person, a counter is at the height of a kitchen worktop, a wardrobe is tall and
 * shallow. The guess is made each time a box is shown, never stored, so better rules reach models
 * already made; what the user picks is stored on the box and always wins.
 *
 * Each kind sits on a layer (furniture, appliances, other) that the viewer can hide, to see the
 * room empty or only what matters.
 */
import { OBJECT_KINDS, type ModelBox, type ObjectKind } from './model-format';

export { OBJECT_KINDS, type ObjectKind };

/** The layers of a space's boxes, in the order the viewer lists them. */
export const OBJECT_LAYERS = ['furniture', 'appliances', 'other'] as const;
export type ObjectLayer = (typeof OBJECT_LAYERS)[number];

/** A range of sizes, meters, both ends included. */
type Range = readonly [number, number];
const within = (v: number, [lo, hi]: Range) => v >= lo && v <= hi;

/**
 * The sizes each kind comes in (meters): height, long side and short side of the footprint. Common
 * furniture sizes, wide enough for a box sized from a scan a few centimeters off. Tried in order:
 * the first that fits names the box.
 */
export const KIND_SIZES: readonly { kind: ObjectKind; h: Range; long: Range; short: Range }[] = [
  { kind: 'fridge', h: [1.4, 2.0], long: [0.45, 0.85], short: [0.5, 0.85] },
  { kind: 'wardrobe', h: [1.4, 2.6], long: [0.6, 4], short: [0.3, 0.75] },
  { kind: 'bed', h: [0.3, 0.75], long: [1.8, 2.3], short: [0.8, 2.0] },
  // A table and a sofa can share a footprint: a table top is 70–80 cm up, a sofa's back higher.
  { kind: 'table', h: [0.7, 0.8], long: [0.6, 3], short: [0.5, 1.3] },
  { kind: 'sofa', h: [0.35, 1.0], long: [1.3, 3.2], short: [0.65, 1.1] },
  { kind: 'counter', h: [0.82, 0.98], long: [0.9, 5], short: [0.5, 0.7] },
  { kind: 'coffeeTable', h: [0.25, 0.55], long: [0.5, 1.5], short: [0.35, 1.0] },
  { kind: 'chair', h: [0.4, 1.1], long: [0.3, 0.65], short: [0.3, 0.65] },
  { kind: 'cabinet', h: [0.5, 1.4], long: [0.3, 3], short: [0.25, 0.65] },
];

/** The kind a box's size suggests; 'other' when no kind fits. */
export function guessKind(box: Pick<ModelBox, 'sx' | 'sy' | 'sz'>): ObjectKind {
  const [long, short] = box.sx >= box.sz ? [box.sx, box.sz] : [box.sz, box.sx];
  const fit = KIND_SIZES.find((k) => within(box.sy, k.h) && within(long, k.long) && within(short, k.short));
  return fit?.kind ?? 'other';
}

/** Where a box's kind comes from: the user, the walk's photos, or its size. */
export type KindSource = 'user' | 'photos' | 'size';

/**
 * A box's kind and where it comes from: what the user said wins, then what the walk's photos agree
 * on (with how many photos), then the guess from its size.
 */
export function kindOf(box: ModelBox): { kind: ObjectKind; from: KindSource; photos?: number } {
  if (box.kind) return { kind: box.kind, from: 'user' };
  if (box.seen) return { kind: box.seen.kind, from: 'photos', photos: box.seen.photos };
  return { kind: guessKind(box), from: 'size' };
}

/** The box with the kind the user picked; null forgets it, so the app guesses again. */
export function withKind(box: ModelBox, kind: ObjectKind | null): ModelBox {
  const next = { ...box };
  delete next.kind;
  return kind ? { ...next, kind } : next;
}

/** The layer a kind is shown on. */
export function layerOfKind(kind: ObjectKind): ObjectLayer {
  if (kind === 'fridge') return 'appliances';
  return kind === 'other' ? 'other' : 'furniture';
}

/** The layer a box is shown on. */
export const layerOf = (box: ModelBox): ObjectLayer => layerOfKind(kindOf(box).kind);

/** How many boxes are on each layer, every layer listed. */
export function layerCounts(boxes: readonly ModelBox[]): Record<ObjectLayer, number> {
  const counts = Object.fromEntries(OBJECT_LAYERS.map((l) => [l, 0])) as Record<ObjectLayer, number>;
  for (const box of boxes) counts[layerOf(box)]++;
  return counts;
}

/** The boxes on layers that are not hidden. */
export function visibleBoxes(boxes: readonly ModelBox[], hidden: ReadonlySet<ObjectLayer>): ModelBox[] {
  return boxes.filter((b) => !hidden.has(layerOf(b)));
}

/** What a list row calls a box: its kind, and a number when the space has more than one of it. */
export interface KindName {
  kind: ObjectKind;
  from: KindSource;
  /** Photos that named it, when it comes from the photos. */
  photos?: number;
  /** 1, 2… among the boxes of the same kind; null when the box is the only one. */
  n: number | null;
}

/** The kind name of every box (by id), numbered in list order within each kind. */
export function kindNames(boxes: readonly ModelBox[]): Map<string, KindName> {
  const kinds = boxes.map((b) => [b.id, kindOf(b)] as const);
  const totals = new Map<ObjectKind, number>();
  for (const [, { kind }] of kinds) totals.set(kind, (totals.get(kind) ?? 0) + 1);
  const seen = new Map<ObjectKind, number>();
  return new Map(
    kinds.map(([id, about]) => {
      const n = (seen.get(about.kind) ?? 0) + 1;
      seen.set(about.kind, n);
      return [id, { ...about, n: totals.get(about.kind)! > 1 ? n : null }];
    }),
  );
}

import { describe, expect, it } from 'vitest';
import type { ModelBox } from '../src/model-format';
import { parseModelResult } from '../src/model-format';
import {
  guessKind,
  kindNames,
  withKind,
  kindOf,
  layerCounts,
  layerOf,
  layerOfKind,
  visibleBoxes,
} from '../src/object-kinds';

/** A detected box of the given size (meters): long side on x. */
const box = (sx: number, sy: number, sz: number, extra: Partial<ModelBox> = {}): ModelBox => ({
  id: 'b',
  label: '',
  x: 0,
  z: 0,
  sx,
  sy,
  sz,
  yawDeg: 0,
  status: 'ESTIMATED',
  source: 'detected',
  ...extra,
});

describe('guessing what a box is from its size', () => {
  it.each([
    ['bed', 2.0, 0.55, 1.5],
    ['sofa', 2.1, 0.85, 0.9],
    ['table', 1.6, 0.75, 0.9],
    ['coffeeTable', 1.1, 0.42, 0.6],
    ['chair', 0.45, 0.9, 0.5],
    ['wardrobe', 1.8, 2.1, 0.6],
    ['cabinet', 1.2, 0.8, 0.45],
    ['counter', 2.4, 0.9, 0.6],
    ['fridge', 0.7, 1.8, 0.7],
  ] as const)('names a %s', (kind, sx, sy, sz) => {
    expect(guessKind(box(sx, sy, sz))).toBe(kind);
  });

  it('reads the footprint the same whichever way the box lies', () => {
    expect(guessKind(box(1.5, 0.55, 2.0))).toBe('bed');
    expect(guessKind(box(0.6, 2.1, 1.8))).toBe('wardrobe');
  });

  it('stores the user’s kind on a box, or forgets it', () => {
    const sofa = withKind(box(2.0, 0.55, 1.5), 'sofa');
    expect(kindOf(sofa)).toEqual({ kind: 'sofa', from: 'user' });
    expect(withKind(sofa, null)).not.toHaveProperty('kind');
  });

  it('numbers boxes of the same kind, and only those', () => {
    const names = kindNames([
      box(2.0, 0.55, 1.5, { id: 'a' }),
      box(0.45, 0.9, 0.5, { id: 'b' }),
      box(2.0, 0.55, 1.5, { id: 'c', kind: 'bed' }),
    ]);
    expect([...names.values()]).toEqual([
      { kind: 'bed', from: 'size', n: 1 },
      { kind: 'chair', from: 'size', n: null },
      { kind: 'bed', from: 'user', n: 2 },
    ]);
  });

  it('calls a size no kind comes in “other”', () => {
    expect(guessKind(box(0.2, 0.2, 0.2))).toBe('other');
    expect(guessKind(box(3, 2.2, 2))).toBe('other');
  });

  it('keeps the kind the user picked, and says when it is only a guess', () => {
    expect(kindOf(box(2.0, 0.55, 1.5))).toEqual({ kind: 'bed', from: 'size' });
    expect(kindOf(box(2.0, 0.55, 1.5, { kind: 'sofa' }))).toEqual({ kind: 'sofa', from: 'user' });
    // The photos beat the size, and the user beats the photos.
    const seen = box(2.0, 0.55, 1.5, { seen: { kind: 'sofa', photos: 7 } });
    expect(kindOf(seen)).toEqual({ kind: 'sofa', from: 'photos', photos: 7 });
    expect(kindOf({ ...seen, kind: 'table' })).toEqual({ kind: 'table', from: 'user' });
  });
});

describe('the layers of a space’s boxes', () => {
  const bed = box(2.0, 0.55, 1.5);
  const fridge = box(0.7, 1.8, 0.7);
  const lump = box(0.2, 0.2, 0.2);

  it('puts each kind on its layer', () => {
    expect(layerOfKind('fridge')).toBe('appliances');
    expect(layerOfKind('other')).toBe('other');
    expect(layerOfKind('sofa')).toBe('furniture');
    expect([bed, fridge, lump].map(layerOf)).toEqual(['furniture', 'appliances', 'other']);
  });

  it('counts the boxes on every layer, empty ones too', () => {
    expect(layerCounts([bed, bed, lump])).toEqual({ furniture: 2, appliances: 0, other: 1 });
  });

  it('leaves out the boxes on hidden layers', () => {
    expect(visibleBoxes([bed, fridge, lump], new Set(['furniture', 'other']))).toEqual([fridge]);
    expect(visibleBoxes([bed, fridge], new Set())).toEqual([bed, fridge]);
  });

  it('keeps a kind the user stored on a box, and drops one it does not know', () => {
    const read = (kind: unknown) =>
      parseModelResult({ app: 'room-scanner', roomId: 'r', objects: [{ ...box(1, 1, 1), kind }] })!.objects[0];
    expect(read('fridge').kind).toBe('fridge');
    expect(read('spaceship')).not.toHaveProperty('kind');
    const seen = (v: unknown) =>
      parseModelResult({ app: 'room-scanner', roomId: 'r', objects: [{ ...box(1, 1, 1), seen: v }] })!.objects[0];
    expect(seen({ kind: 'bed', photos: 5 }).seen).toEqual({ kind: 'bed', photos: 5 });
    expect(seen({ kind: 'bed', photos: 0 })).not.toHaveProperty('seen');
    expect(seen({ kind: 'boat', photos: 5 })).not.toHaveProperty('seen');
  });

  it('follows the user when they say what a box is', () => {
    expect(layerOf(box(0.2, 0.2, 0.2, { kind: 'chair' }))).toBe('furniture');
  });
});

import { describe, expect, it } from 'vitest';
import type { Mask } from '../src/hull';
import { keepCentralObject, maskShare, maskUsable, modelInput, predictionToMask } from '../src/segment';

const mask = (rows: string[]): Mask => ({
  width: rows[0].length,
  height: rows.length,
  data: Uint8Array.from(rows.join('').split(''), (c) => (c === '#' ? 1 : 0)),
});
const rowsOf = (m: Mask) =>
  Array.from({ length: m.height }, (_, y) =>
    Array.from(m.data.subarray(y * m.width, (y + 1) * m.width), (v) => (v ? '#' : '.')).join(''),
  );

describe('modelInput', () => {
  it('scales by the brightest value and normalizes each channel, channels first', () => {
    const rgba = new Uint8ClampedArray([200, 100, 0, 255, 0, 0, 100, 255, 0, 0, 0, 255, 0, 0, 0, 0]);
    const input = modelInput(rgba, 2);
    expect(input.length).toBe(12);
    expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229); // red of pixel 0
    expect(input[4]).toBeCloseTo((0.5 - 0.456) / 0.224); // green of pixel 0
    expect(input[9]).toBeCloseTo((0.5 - 0.406) / 0.225); // blue of pixel 1
    expect(input[3]).toBeCloseTo(-0.485 / 0.229); // red of pixel 3 (alpha ignored)
  });

  it('refuses an image of the wrong size', () => {
    expect(() => modelInput(new Uint8ClampedArray(12), 2)).toThrow();
  });
});

describe('keepCentralObject', () => {
  it('keeps the region in the middle and drops specks at the edges', () => {
    expect(
      rowsOf(
        keepCentralObject(
          mask(['##.......', '.........', '...###...', '...###...', '...###...', '.........', '........#']),
        ),
      ),
    ).toEqual(['.........', '.........', '...###...', '...###...', '...###...', '.........', '.........']);
  });

  it('prefers a big region slightly off center to a speck in the middle', () => {
    const out = keepCentralObject(
      mask(['..........', '.#####....', '.#####....', '.#####..#.', '.#####....', '.#####....', '..........']),
    );
    expect(maskShare(out)).toBeCloseTo(25 / 70);
  });

  it('fills holes but keeps gaps that open to the background', () => {
    expect(rowsOf(keepCentralObject(mask(['.......', '.#####.', '.#...#.', '.#####.', '.#...#.', '.#...#.'])))).toEqual(
      ['.......', '.#####.', '.#####.', '.#####.', '.#...#.', '.#...#.'],
    );
  });

  it('returns an empty mask when there is nothing', () => {
    expect(maskShare(keepCentralObject(mask(['...', '...'])))).toBe(0);
  });
});

describe('predictionToMask', () => {
  it('stretches, resamples and thresholds the saliency map', () => {
    // 4 × 4 map with a bright 2 × 2 center, values not in 0–1.
    const p = Float32Array.from([2, 2, 2, 2, 2, 9, 9, 2, 2, 9, 9, 2, 2, 2, 2, 2]);
    expect(rowsOf(predictionToMask(p, 8, 8, 4))).toEqual([
      '........',
      '........',
      '..####..',
      '..####..',
      '..####..',
      '..####..',
      '........',
      '........',
    ]);
  });

  it('gives an empty mask for a flat map', () => {
    expect(maskShare(predictionToMask(new Float32Array(16).fill(0.3), 4, 4, 4))).toBe(0);
  });
});

describe('maskUsable', () => {
  it('needs an object that is neither a speck nor the whole photo', () => {
    const of = (share: number) => {
      const data = new Uint8Array(1000);
      data.fill(1, 0, Math.round(share * 1000));
      return { width: 40, height: 25, data };
    };
    expect(maskUsable(of(0.005))).toBe(false);
    expect(maskUsable(of(0.3))).toBe(true);
    expect(maskUsable(of(0.95))).toBe(false);
  });
});

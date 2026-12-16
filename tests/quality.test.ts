import { describe, expect, it } from 'vitest';
import { analyzePixels } from '../src/quality';

const W = 32;
const H = 32;

function image(fill: (x: number, y: number) => number) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const v = fill(x, y);
      rgba.set([v, v, v, 255], (y * W + x) * 4);
    }
  return rgba;
}

const flat = image(() => 128);
const checker = image((x, y) => (((x >> 2) + (y >> 2)) % 2 ? 255 : 0));

describe('analyzePixels', () => {
  it('reports no sharpness or texture on a flat image', () => {
    const s = analyzePixels(flat, W, H);
    expect(s.sharpness).toBe(0);
    expect(s.texture).toBe(0);
    expect(s.brightness).toBeCloseTo(128 / 255, 3);
  });

  it('scores a high-contrast pattern as sharp and textured', () => {
    const s = analyzePixels(checker, W, H);
    expect(s.sharpness).toBeGreaterThan(100);
    expect(s.texture).toBeGreaterThan(0.3);
  });

  it('measures blown-out pixels', () => {
    expect(
      analyzePixels(
        image(() => 255),
        W,
        H,
      ).clipped,
    ).toBe(1);
    expect(analyzePixels(checker, W, H).clipped).toBeCloseTo(0.5, 1);
  });

  it('rejects a buffer that is too small', () => {
    expect(() => analyzePixels(new Uint8ClampedArray(10), W, H)).toThrow(RangeError);
  });
});

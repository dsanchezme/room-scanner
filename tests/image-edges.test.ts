import { describe, expect, it } from 'vitest';
import { findEdge, toGrey, type GreyImage } from '../src/image-edges';

const W = 200;
const H = 300;

/** A picture split by the line through two points (pixels): dark on one side, light on the other, with some noise. */
function split(a: [number, number], b: [number, number], noise = 0, seed = 3): GreyImage {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const data = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const side = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      data[y * W + x] = (side > 0 ? 150 : 120) + noise * rand();
    }
  }
  return { data, width: W, height: H };
}

/** How far a point (shares) is from the line through two points (pixels), in pixels. */
function gap(p: [number, number], a: [number, number], b: [number, number]): number {
  const [x, y] = [p[0] * W, p[1] * H];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return Math.abs((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / l;
}

describe('findEdge', () => {
  it('finds a slanted edge through the point, on the line', () => {
    const a: [number, number] = [0, 120];
    const b: [number, number] = [200, 175];
    const edge = findEdge(split(a, b, 6), [0.5, 0.5]);
    expect(edge).not.toBeNull();
    expect(gap(edge!.a, a, b)).toBeLessThan(1.2);
    expect(gap(edge!.b, a, b)).toBeLessThan(1.2);
    // It runs across the searched square, not only a few pixels.
    expect(Math.hypot((edge!.b[0] - edge!.a[0]) * W, (edge!.b[1] - edge!.a[1]) * H)).toBeGreaterThan(50);
    expect(edge!.cover).toBeGreaterThan(0.8);
  });

  it('finds an upright edge', () => {
    const a: [number, number] = [104, 0];
    const b: [number, number] = [98, 300];
    const edge = findEdge(split(a, b, 4), [0.48, 0.4]);
    expect(edge).not.toBeNull();
    expect(gap(edge!.a, a, b)).toBeLessThan(1.2);
    expect(gap(edge!.b, a, b)).toBeLessThan(1.2);
  });

  it('takes the edge nearest the point when two are in view', () => {
    const data = new Uint8ClampedArray(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = y < 130 ? 100 : y < 170 ? 140 : 180;
    const edge = findEdge({ data, width: W, height: H }, [0.5, 165 / H]);
    expect(edge).not.toBeNull();
    expect(Math.abs(edge!.a[1] * H - 170)).toBeLessThan(1.5);
  });

  it('stops where the edge ends, near the point', () => {
    // An edge from the left only to the middle.
    const data = new Uint8ClampedArray(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = y > 150 && x < 100 ? 90 : 160;
    const edge = findEdge({ data, width: W, height: H }, [0.45, 0.5]);
    expect(edge).not.toBeNull();
    expect(Math.max(edge!.a[0], edge!.b[0]) * W).toBeLessThan(103);
  });

  it('finds nothing on a plain picture or on noise alone', () => {
    const plain = { data: new Uint8ClampedArray(W * H).fill(128), width: W, height: H };
    expect(findEdge(plain, [0.5, 0.5])).toBeNull();
    let s = 9;
    const noisy = plain.data.map(() => 128 + (((s = (s * 16807) % 2147483647) % 7) - 3));
    expect(findEdge({ data: noisy, width: W, height: H }, [0.5, 0.5])).toBeNull();
  });

  it('finds nothing when the point is off the picture', () => {
    expect(findEdge(split([0, 120], [200, 175]), [1.5, 0.5])).toBeNull();
  });
});

describe('toGrey', () => {
  it('weighs green most', () => {
    const grey = toGrey(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]), 3, 1);
    expect(Array.from(grey.data)).toEqual([76, 150, 29]);
  });
});

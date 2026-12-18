import { describe, expect, it } from 'vitest';
import { handRegion, withoutHand } from '../src/hand-cut';
import type { Mask } from '../src/hull';
import type { NormPoint } from '../src/selection';

const W = 100;
const H = 100;

/** A made-up right hand, fingers pointing up, wrist at (x, y) in shares of the picture, `size` the palm's length. */
function hand(x: number, y: number, size: number): NormPoint[] {
  const pts: NormPoint[] = [{ x, y }];
  // Thumb, then four fingers: each 4 points going up from the palm.
  const bases = [-0.45, -0.3, -0.1, 0.1, 0.3];
  bases.forEach((dx, f) => {
    for (let k = 1; k <= 4; k++) {
      const up = f === 0 ? 0.2 + k * 0.15 : 1 + (k - 1) * 0.25;
      pts.push({ x: x + dx * size, y: y - up * size });
    }
  });
  return pts;
}

const rect = (x0: number, y0: number, x1: number, y1: number): Mask => {
  const data = new Uint8Array(W * H);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data[y * W + x] = 1;
  return { width: W, height: H, data };
};
const count = (m: Mask) => m.data.reduce((a, v) => a + v, 0);

describe('handRegion', () => {
  it('covers the palm and the fingers, and nothing far from the hand', () => {
    const region = handRegion([hand(0.5, 0.9, 0.3)], W, H);
    expect(region.data[85 * W + 50]).toBe(1); // palm
    expect(region.data[40 * W + 47]).toBe(1); // a finger
    expect(region.data[10 * W + 10]).toBe(0);
    expect(region.data[50 * W + 95]).toBe(0);
  });

  it('ignores a hand with missing points', () => {
    expect(count(handRegion([hand(0.5, 0.9, 0.3).slice(0, 10)], W, H))).toBe(0);
  });
});

describe('withoutHand', () => {
  it('cuts the hand that sticks out below the object', () => {
    const object = rect(30, 10, 70, 50);
    const region = handRegion([hand(0.5, 0.95, 0.3)], W, H);
    const joined: Mask = { ...object, data: object.data.map((v, i) => v | region.data[i]) };
    const cut = withoutHand(joined, region);
    expect(cut.data[90 * W + 50]).toBe(0);
    expect(cut.data[20 * W + 50]).toBe(1);
  });

  it('fills back a finger in front of the object instead of carving a hole', () => {
    const object = rect(10, 10, 90, 90);
    // A finger crossing the middle only, its ends inside the object.
    const finger: Mask = rect(45, 30, 55, 70);
    const cut = withoutHand(object, finger);
    expect(count(cut)).toBe(count(object));
  });

  it('leaves the outline alone when the hand would take almost all of it', () => {
    const object = rect(40, 40, 50, 50);
    expect(withoutHand(object, rect(0, 0, 100, 100))).toBe(object);
  });
});

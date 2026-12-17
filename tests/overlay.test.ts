import { describe, expect, it } from 'vitest';
import { orbitMapAngle, outlinePixels, PREVIEW_VFOV_DEG, toScreen } from '../src/overlay';

describe('toScreen', () => {
  const W = 400;
  const H = 800;
  const ppd = H / PREVIEW_VFOV_DEG;

  it('puts the target the camera points at in the centre', () => {
    expect(toScreen({ headingDeg: 50, pitchDeg: 0 }, { headingDeg: 50, pitchDeg: 0 }, W, H)).toEqual({
      x: 200,
      y: 400,
    });
  });

  it('places a target to the right and above when it is right and up', () => {
    const p = toScreen({ headingDeg: 350, pitchDeg: 0 }, { headingDeg: 10, pitchDeg: 10 }, W, H);
    expect(p.x).toBeCloseTo(200 + 20 * ppd);
    expect(p.y).toBeCloseTo(400 - 10 * ppd);
  });

  it('compresses horizontal offsets when looking up', () => {
    const level = toScreen({ headingDeg: 0, pitchDeg: 0 }, { headingDeg: 20, pitchDeg: 0 }, W, H);
    const up = toScreen({ headingDeg: 0, pitchDeg: 60 }, { headingDeg: 20, pitchDeg: 60 }, W, H);
    expect(up.x - 200).toBeCloseTo((level.x - 200) / 2);
  });
});

describe('orbitMapAngle', () => {
  it('draws where the user stands at the bottom of the walk map', () => {
    expect(orbitMapAngle(120, 120)).toBeCloseTo(Math.PI / 2);
  });

  it('puts the places reached by walking right on the right side', () => {
    // Walking right turns the camera heading down: a slot at -90° is a quarter walk to the right.
    expect(orbitMapAngle(10, 280)).toBeCloseTo(0);
    expect(orbitMapAngle(10, 100)).toBeCloseTo(Math.PI);
  });
});

describe('outlinePixels', () => {
  it('draws the edge solid, tints the inside and leaves the rest clear', () => {
    const data = new Uint8Array(25);
    for (let y = 1; y < 4; y++) for (let x = 1; x < 4; x++) data[y * 5 + x] = 1;
    const px = outlinePixels({ width: 5, height: 5, data });
    const alpha = (x: number, y: number) => px[(y * 5 + x) * 4 + 3];
    expect(alpha(0, 0)).toBe(0);
    expect(alpha(1, 1)).toBe(255);
    expect(alpha(2, 2)).toBeGreaterThan(0);
    expect(alpha(2, 2)).toBeLessThan(255);
  });
});

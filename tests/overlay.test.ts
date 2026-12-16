import { describe, expect, it } from 'vitest';
import { PREVIEW_VFOV_DEG, toScreen } from '../src/overlay';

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

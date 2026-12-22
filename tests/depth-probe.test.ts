import { describe, expect, it } from 'vitest';
import {
  centerDepth,
  DEPTH_PROBE,
  DepthMark,
  depthVerdict,
  fitPlane,
  gridPoints,
  median,
  readFrame,
  tapeError,
  unproject,
  type DepthFrame,
  type DepthSample,
} from '../src/depth-probe';
import type { Vec3 } from '../src/hull';

/** A phone's lens: about 50° across and 65° up and down (column-major, as WebXR gives it). */
const PROJECTION = [2.14, 0, 0, 0, 0, 1.57, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0];

/** A made-up random source, so the noise is the same on every run. */
function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/**
 * The grid of depth samples of a flat wall `distance` meters straight ahead, turned `turnDeg`
 * about the vertical, with `noiseM` of noise (uniform, ±) on each sample.
 */
function wall(distance: number, turnDeg = 0, noiseM = 0, seed = 1): DepthSample[] {
  const rand = random(seed);
  const turn = (turnDeg * Math.PI) / 180;
  // The wall's plane: points p with n · p = −distance, n facing the camera.
  const n: Vec3 = [Math.sin(turn), 0, Math.cos(turn)];
  return gridPoints().map(([u, v]) => {
    // The ray through (u, v) at depth 1, and how far along the axis it meets the wall.
    const ray = unproject({ u, v, d: 1 }, PROJECTION);
    const d = -distance / (n[0] * ray[0] + n[1] * ray[1] + n[2] * ray[2]);
    return { u, v, d: d + (rand() * 2 - 1) * noiseM };
  });
}

describe('depth samples as points', () => {
  it('puts the center of the picture straight ahead and the corners out along the lens', () => {
    expect(unproject({ u: 0.5, v: 0.5, d: 2 }, PROJECTION)).toEqual([0, 0, -2]);
    const [x, y, z] = unproject({ u: 1, v: 0, d: 2 }, PROJECTION);
    // The top right corner: right and up by the lens's half angles.
    expect(x).toBeCloseTo(2 / 2.14, 6);
    expect(y).toBeCloseTo(2 / 1.57, 6);
    expect(z).toBe(-2);
  });

  it('lays a grid over the whole picture', () => {
    const points = gridPoints();
    // The grid, and a 3 × 3 patch at the center.
    expect(points).toHaveLength(DEPTH_PROBE.gridCols * DEPTH_PROBE.gridRows + 9);
    expect(points).toContainEqual([0.5, 0.5]);
    for (const [u, v] of points) {
      expect(u).toBeGreaterThan(0);
      expect(u).toBeLessThan(1);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('the distance straight ahead', () => {
  it('is the middle of the center patch, leaving out samples with no depth', () => {
    const samples: DepthSample[] = [
      { u: 0.5, v: 0.5, d: 1.5 },
      { u: 0.51, v: 0.49, d: 1.52 },
      { u: 0.49, v: 0.5, d: 0 },
      { u: 0.52, v: 0.52, d: 1.48 },
      // Outside the patch: not counted.
      { u: 0.9, v: 0.5, d: 3 },
    ];
    expect(centerDepth(samples)).toBe(1.5);
    expect(centerDepth([{ u: 0.5, v: 0.5, d: 0 }])).toBeNull();
  });

  it('takes the middle value', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('how flat a wall comes out', () => {
  it('fits the plane of a wall seen straight on or at an angle', () => {
    for (const turn of [0, 30]) {
      const plane = fitPlane(wall(2, turn).map((s) => unproject(s, PROJECTION)))!;
      expect(plane.rmsM).toBeLessThan(1e-9);
      // The normal points back along the wall's own, either way round.
      expect(Math.abs(plane.normal[0])).toBeCloseTo(Math.sin((turn * Math.PI) / 180), 6);
      expect(Math.abs(plane.normal[2])).toBeCloseTo(Math.cos((turn * Math.PI) / 180), 6);
    }
  });

  it('gives the spread of noisy points about the plane', () => {
    // Uniform noise of ±3 cm along the axis has a spread (root mean square) of 3/√3 ≈ 1.7 cm.
    const plane = fitPlane(wall(2, 0, 0.03).map((s) => unproject(s, PROJECTION)))!;
    expect(plane.rmsM).toBeGreaterThan(0.014);
    expect(plane.rmsM).toBeLessThan(0.02);
  });

  it('gives no plane for points on a line', () => {
    expect(
      fitPlane([
        [0, 0, -1],
        [1, 0, -1],
        [2, 0, -1],
      ]),
    ).toBeNull();
    expect(fitPlane([[0, 0, -1]])).toBeNull();
  });
});

describe('one frame', () => {
  it('reads the distance, the hit test and the flatness of a wall', () => {
    const frame = readFrame(wall(1.8), PROJECTION, 1.79);
    expect(frame.centerM).toBeCloseTo(1.8, 6);
    expect(frame.hitM).toBe(1.79);
    expect(frame.flatM).toBeLessThan(1e-6);
    expect(frame.validShare).toBe(1);
  });

  it('says nothing of flatness when most of the picture has no depth', () => {
    const holes = wall(1.8).map((s, i) => (i % 3 ? { ...s, d: 0 } : s));
    const frame = readFrame(holes, PROJECTION, null);
    expect(frame.validShare).toBeLessThan(DEPTH_PROBE.minValidShare);
    expect(frame.flatM).toBeNull();
  });
});

describe('a marked distance', () => {
  const frames = (distance: number, noise: number) =>
    Array.from({ length: DEPTH_PROBE.markFrames }, (_, i) =>
      readFrame(wall(distance, 0, noise, i + 1), PROJECTION, null),
    );

  it('collects about a second of frames, then is full', () => {
    const mark = new DepthMark();
    const all = frames(2, 0.01);
    all.slice(0, -1).forEach((f) => expect(mark.add(f)).toBe(false));
    expect(mark.add(all.at(-1)!)).toBe(true);
    expect(mark.add(all[0])).toBe(true);
    expect(mark.summary().frames).toBe(DEPTH_PROBE.markFrames);
  });

  it('sums up the distance, how much it wavered and the flatness', () => {
    const mark = new DepthMark();
    for (const f of frames(2, 0.02)) mark.add(f);
    const s = mark.summary();
    expect(s.depthM!).toBeCloseTo(2, 1);
    expect(s.noiseM!).toBeGreaterThan(0);
    expect(s.noiseM!).toBeLessThan(0.04);
    expect(s.flatM!).toBeGreaterThan(0.005);
    expect(s.hitM).toBeNull();
    expect(s.validShare).toBe(1);
  });

  it('has nothing to say before its first frame', () => {
    expect(new DepthMark().summary()).toEqual({
      frames: 0,
      depthM: null,
      noiseM: null,
      hitM: null,
      flatM: null,
      validShare: 0,
    });
  });
});

describe('against the tape', () => {
  const mark = (depthM: number | null, flatM: number | null) => ({
    frames: 30,
    depthM,
    noiseM: 0.01,
    hitM: null,
    flatM,
    validShare: 1,
  });

  it('gives the error, positive when the depth reads further', () => {
    expect(tapeError(mark(2.03, 0.01), 200)).toBeCloseTo(0.03, 9);
    expect(tapeError(mark(1.97, 0.01), 200)).toBeCloseTo(-0.03, 9);
    expect(tapeError(mark(null, 0.01), 200)).toBeNull();
    expect(tapeError(mark(2, 0.01), null)).toBeNull();
    expect(tapeError(mark(2, 0.01), 0)).toBeNull();
  });

  it('judges the depth by its worst measured mark', () => {
    const good = { mark: mark(2.02, 0.01), tapeCm: 200 };
    const usable = { mark: mark(3.1, 0.02), tapeCm: 300 };
    const poor = { mark: mark(1.2, 0.01), tapeCm: 100 };
    expect(depthVerdict([good])).toBe('good');
    expect(depthVerdict([good, usable])).toBe('usable');
    expect(depthVerdict([good, usable, poor])).toBe('poor');
    // A wavy wall is poor however right the distance.
    expect(depthVerdict([{ mark: mark(2, 0.06), tapeCm: 200 }])).toBe('poor');
    // Marks without the tape are left out; none measured says nothing.
    expect(depthVerdict([{ mark: mark(2, 0.01), tapeCm: null }])).toBe('unknown');
    expect(depthVerdict([good, { mark: mark(9, 0.01), tapeCm: null }])).toBe('good');
  });
});

it('keeps a frame shape the device code can fill', () => {
  const frame: DepthFrame = { centerM: null, hitM: null, flatM: null, validShare: 0 };
  expect(new DepthMark().add(frame)).toBe(false);
});

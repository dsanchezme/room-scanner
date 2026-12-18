import { describe, expect, it } from 'vitest';
import {
  agreement,
  outlineCovers,
  calibrate,
  cameraAxes,
  carve,
  defaultParams,
  dilate,
  downsample,
  evaluate,
  gridHalfSize,
  keptVoxels,
  makeCamera,
  project,
  resizeCamera,
  voxelSize,
  type Mask,
} from '../src/hull';
import { renderOrbit } from './synthetic-object';

const mask = (rows: string[]): Mask => ({
  width: rows[0].length,
  height: rows.length,
  data: Uint8Array.from(rows.join('').split(''), (c) => (c === '#' ? 1 : 0)),
});
const rowsOf = (m: Mask) =>
  Array.from({ length: m.height }, (_, y) =>
    Array.from(m.data.subarray(y * m.width, (y + 1) * m.width), (v) => (v ? '#' : '.')).join(''),
  );

/** Extent of voxel centers along each axis. */
function extent(voxels: Float32Array): number[] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < voxels.length; i += 3)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], voxels[i + a]);
      max[a] = Math.max(max[a], voxels[i + a]);
    }
  return max.map((x, a) => x - min[a]);
}

describe('camera model', () => {
  it('points north at heading 0 and east at heading 90, with a level right axis', () => {
    const north = cameraAxes(0, 0);
    expect(north.forward[2]).toBeCloseTo(-1);
    expect(north.right[0]).toBeCloseTo(1);
    expect(north.up[1]).toBeCloseTo(1);
    const east = cameraAxes(90, -30);
    expect(east.forward[0]).toBeCloseTo(Math.cos(Math.PI / 6));
    expect(east.forward[1]).toBeCloseTo(-0.5);
    expect(east.right[1]).toBe(0);
  });

  it('puts the camera the ring radius back from the aim point and projects that point to the middle', () => {
    const view = { headingDeg: 45, pitchDeg: -30, ring: 1, mask: mask(['....', '....', '....']) };
    const params = { ...defaultParams([view]), ringRadius: [1, 2], ringAimY: [0, 0.1] };
    const cam = makeCamera(view, 0, params);
    expect(Math.hypot(cam.center[0], cam.center[1] - 0.1, cam.center[2])).toBeCloseTo(2);
    const hit = project(cam, 0, 0.1, 0)!;
    expect(hit.px).toBeCloseTo(2);
    expect(hit.py).toBeCloseTo(1.5);
    expect(hit.depth).toBeCloseTo(2);
    // Behind the camera: nothing.
    expect(project(cam, cam.center[0] * 2, 0.1 + (cam.center[1] - 0.1) * 2, cam.center[2] * 2)).toBeNull();
    // The same camera for a bigger image keeps the field of view.
    const big = resizeCamera(cam, 8, 6);
    expect(project(big, 0, 0.1, 0)!.px).toBeCloseTo(4);
    expect(big.focal).toBeCloseTo(cam.focal * 2);
  });
});

describe('mask helpers', () => {
  it('dilates by whole pixels', () => {
    expect(rowsOf(dilate(mask(['.....', '.....', '..#..', '.....', '.....']), 1))).toEqual([
      '.....',
      '.###.',
      '.###.',
      '.###.',
      '.....',
    ]);
  });

  it('downsamples keeping every object pixel', () => {
    const small = downsample(mask(['#...', '....', '....', '...#']), 2);
    expect(rowsOf(small)).toEqual(['#.', '.#']);
  });
});

describe('visual hull', () => {
  // A 120 × 75 × 60 cm table seen from rings 1.8 m, 1.5 m and 2 m away; units are ring 0's radius.
  const views = renderOrbit({ width: 96, height: 128 });
  const truth = { ...defaultParams(views), fovDeg: 68, ringRadius: [1, 1.5 / 1.8, 2 / 1.8], ringAimY: [0, 0, 0] };

  it('carves the right shape when the cameras are right', () => {
    const cams = views.map((v, i) => makeCamera(v, i, truth));
    const grid = { n: 48, half: gridHalfSize(views, cams) };
    const [x, y, z] = extent(keptVoxels(carve(views, cams, grid), grid));
    const step = voxelSize(grid);
    expect(x).toBeCloseTo(1.2 / 1.8, 0);
    expect(Math.abs(x - 1.2 / 1.8)).toBeLessThan(2 * step);
    expect(Math.abs(z - 0.6 / 1.8)).toBeLessThan(3 * step);
    expect(Math.abs(y - 0.75 / 1.8)).toBeLessThan(0.15 * (0.75 / 1.8) + step);
  });

  it('scores the true cameras above wrong ones', () => {
    const right = evaluate(views, truth).score;
    expect(right).toBeGreaterThan(0.95);
    expect(evaluate(views, { ...truth, ringAimY: [0, 0, 0.2] }).score).toBeLessThan(right - 0.1);
    expect(evaluate(views, { ...truth, ringRadius: [1, 1.2, 1.11] }).score).toBeLessThan(right - 0.05);
  });

  it('agreement is the share of the outline the hull covers', () => {
    const cam = makeCamera(views[0], 0, truth);
    expect(agreement(views[0].mask, cam, new Float32Array(0), 0.01)).toBe(0);
  });

  it('outlineCovers is the share of the drawn hull the outline covers', () => {
    const cams = views.map((v, i) => makeCamera(v, i, truth));
    const grid = { n: 40, half: gridHalfSize(views, cams) };
    const voxels = keptVoxels(carve(views, cams, grid), grid);
    const step = (2 * grid.half) / grid.n;
    const cam = cams[0];
    const whole = outlineCovers(views[0].mask, cam, voxels, step);
    expect(whole).toBeGreaterThan(0.5);
    const half = {
      ...views[0].mask,
      data: views[0].mask.data.map((v, p) => (p < views[0].mask.data.length / 2 ? 0 : v)),
    };
    expect(outlineCovers(half, cam, voxels, step)).toBeLessThan(whole - 0.2);
    expect(outlineCovers(views[0].mask, cam, new Float32Array(0), step)).toBe(0);
  });

  it('calibrates from the sensor values alone, despite compass errors, to the right proportions', () => {
    const noisy = renderOrbit({ width: 96, height: 128, headingNoiseDeg: 8 });
    const small = noisy.map((v) => ({ ...v, mask: downsample(v.mask, 100) }));
    const progress: number[] = [];
    const { params, kept } = calibrate(small, (f) => progress.push(f));
    expect(progress.at(-1)).toBe(1);
    expect(kept.filter(Boolean).length).toBeGreaterThan(40);
    const { score, voxels } = evaluate(noisy, params, 56);
    expect(score).toBeGreaterThan(0.9);
    const [x, y, z] = extent(voxels);
    expect(z / x).toBeGreaterThan(0.5 * 0.85);
    expect(z / x).toBeLessThan(0.5 * 1.2);
    expect(y / x).toBeGreaterThan(0.625 * 0.85);
    expect(y / x).toBeLessThan(0.625 * 1.2);
  }, 60_000);
});

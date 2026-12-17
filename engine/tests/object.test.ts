// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { aimPoint, analyzeObject, insideCrop, objectScaleSamples, supportHeight } from '../src/object-analysis';
import { mulMatVec, type Vec3 } from '../src/math';
import { syntheticObjectScene, TILTED } from './helpers';

const LENGTH_ONLY = [{ key: 'objectLength', valueCm: 160 }];
const OFFSET: Vec3 = [3, -1, 7];
const SCALE = 0.37;

/** A point of the scene (meters, before the move) in reconstruction coordinates. */
const place = (p: Vec3): Vec3 => {
  const r = mulMatVec(TILTED, p);
  return [r[0] * SCALE + OFFSET[0], r[1] * SCALE + OFFSET[1], r[2] * SCALE + OFFSET[2]];
};
/** Applies a column-major 4×4 matrix to a point. */
const apply = (m: number[], p: Vec3): Vec3 => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];

describe('aimPoint', () => {
  it('finds where all the photos look', () => {
    const target: Vec3 = [1, 2, 3];
    const cameras = [
      [5, 2, 3],
      [1, 7, 3],
      [1, 2, -4],
      [4, 5, 6],
    ].map((c) => ({
      center: c as Vec3,
      forward: [target[0] - c[0], target[1] - c[1], target[2] - c[2]] as Vec3,
    }));
    const found = aimPoint(cameras)!;
    found.forEach((v, i) => expect(v).toBeCloseTo(target[i], 6));
  });

  it('gives up when every photo looks the same way', () => {
    expect(
      aimPoint([
        { center: [0, 0, 0], forward: [0, 0, 1] },
        { center: [1, 0, 0], forward: [0, 0, 1] },
      ]),
    ).toBeNull();
  });
});

describe('supportHeight', () => {
  it('finds the floor under a table, not the table top', () => {
    const { points } = syntheticObjectScene();
    expect(supportHeight(points, [0, 0.45, 0], 1.4)).toBeCloseTo(0, 2);
  });
});

describe('objectScaleSamples', () => {
  it('pairs length, width and height with the object’s matching sizes', () => {
    const samples = objectScaleSamples(
      [
        { key: 'objectLength', valueCm: 200 },
        { key: 'objectHeight', valueCm: 50 },
        { key: 'objectWidth', valueCm: null },
      ],
      { long: 4, short: 2, height: 1 },
    );
    expect(samples).toEqual([
      { key: 'objectLength', meters: 2, modelUnits: 4 },
      { key: 'objectHeight', meters: 0.5, modelUnits: 1 },
    ]);
  });
});

describe('analyzeObject', () => {
  const scene = syntheticObjectScene({ rotation: TILTED, scale: SCALE, offset: OFFSET });
  const result = analyzeObject({ points: scene.points, cameras: scene.cameras, measures: LENGTH_ONLY });

  it('measures the object alone, scaled by one tape value', () => {
    expect(result.warnings).toEqual([]);
    expect(result.scale.status).toBe('ESTIMATED');
    expect(result.dimensions.length).toEqual({ valueCm: 160, status: 'MEASURED' });
    expect(result.dimensions.width.status).toBe('ESTIMATED');
    expect(Math.abs(result.dimensions.width.valueCm! - 90)).toBeLessThanOrEqual(3);
    expect(result.dimensions.height.status).toBe('ESTIMATED');
    expect(Math.abs(result.dimensions.height.valueCm! - 75)).toBeLessThanOrEqual(3);
    expect(result.objects).toEqual([]);
  });

  it('puts the object on y = 0, centered, its long side along X', () => {
    const corner = apply(result.matrix, place([0.8, 0.75, 0.45]));
    expect(corner[1]).toBeCloseTo(0.75, 1);
    expect(Math.abs(corner[0])).toBeCloseTo(0.8, 1);
    expect(Math.abs(corner[2])).toBeCloseTo(0.45, 1);
    const foot = apply(result.matrix, place([0.75, 0, 0.4]));
    expect(foot[1]).toBeCloseTo(0, 1);
    expect(result.outline).toHaveLength(4);
  });

  it('cuts out the table, legs included, and nothing else', () => {
    const crop = result.crop!;
    const inside = (p: Vec3) => insideCrop(crop, ...place(p));
    expect(inside([0, 0.75, 0])).toBe(true); // table top
    expect(inside([0.75, 0.05, 0.4])).toBe(true); // foot of a leg
    expect(inside([0, 0, 0])).toBe(false); // floor under the table
    expect(inside([1.15, 0.5, 0.1])).toBe(false); // the chair next to it
    expect(inside([1.5, 0, 1])).toBe(false); // floor around it
    expect(inside([0, 1.5, 2.5])).toBe(false); // a wall
  });

  it('works whatever the frame and scale of the reconstruction', () => {
    const plain = syntheticObjectScene();
    const other = analyzeObject({ points: plain.points, cameras: plain.cameras, measures: LENGTH_ONLY });
    expect(Math.abs(other.dimensions.width.valueCm! - result.dimensions.width.valueCm!)).toBeLessThanOrEqual(2);
  });

  it('keeps sizes pending without a tape value', () => {
    const noTape = analyzeObject({ points: scene.points, cameras: scene.cameras, measures: [] });
    expect(noTape.warnings).toEqual(['noScale']);
    expect(noTape.dimensions.length).toEqual({ valueCm: null, status: 'PENDING' });
    expect(noTape.crop).not.toBeNull(); // still cut out, at the reconstruction's own scale
  });

  it('says so when there is no object where the photos look', () => {
    const empty = syntheticObjectScene({ empty: true });
    const none = analyzeObject({ points: empty.points, cameras: empty.cameras, measures: LENGTH_ONLY });
    expect(none.warnings).toEqual(['objectNotFound', 'noScale']);
    expect(none.crop).toBeNull();
    expect(none.dimensions.length).toEqual({ valueCm: 160, status: 'MEASURED' });
    expect(none.dimensions.width).toEqual({ valueCm: null, status: 'PENDING' });
  });
});

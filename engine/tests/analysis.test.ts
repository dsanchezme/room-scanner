// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { analyze, detectObjects, estimateUp, scaleSamples, solveScale, wallAngle } from '../src/analysis';
import { dot, mulMatVec, normalize, rotY, type Vec3 } from '../src/math';
import { random, syntheticRoom, TILTED } from './helpers';

const TAPE = [
  { key: 'length', valueCm: 400 },
  { key: 'width', valueCm: 300 },
  { key: 'height', valueCm: 250 },
];

describe('estimateUp', () => {
  it('finds the vertical from upright cameras in any frame', () => {
    const { cameras } = syntheticRoom({ length: 4, width: 3, height: 2.5, rotation: TILTED });
    const up = estimateUp(cameras);
    const truth = normalize(mulMatVec(TILTED, [0, 1, 0]));
    expect(dot(up, truth)).toBeGreaterThan(0.999);
  });

  it('falls back to the photos’ own up when they all face one way (a facade)', () => {
    const cam = { imageId: 1, cameraId: 1, name: 'a', center: [0, 0, 0] as Vec3, right: [1, 0, 0] as Vec3 };
    const up = estimateUp([
      { ...cam, down: [0, -1, 0], forward: [0, 0, 1] },
      { ...cam, down: [0, -0.9, 0.1], forward: [0, 0.1, 1] },
    ]);
    expect(up[1]).toBeGreaterThan(0.99);
  });
});

describe('wallAngle', () => {
  it('recovers how far the walls are turned', () => {
    const { points } = syntheticRoom({ length: 4, width: 3, height: 2.5, rotation: rotY(0.4) });
    const angle = wallAngle(points);
    // Turning back by the found angle aligns the walls: 0.4 rad or 0.4 ± 90°.
    const diff = Math.abs(((Math.PI / 2 - angle - 0.4 + Math.PI) % (Math.PI / 2)) - Math.PI / 2);
    expect(Math.min(diff, Math.PI / 2 - diff)).toBeLessThan(0.02);
  });
});

describe('scale', () => {
  const ext = { long: 8, short: 6, height: 5 };

  it('pairs length and width by size, whatever the user called them', () => {
    const samples = scaleSamples(
      'room',
      [
        { key: 'length', valueCm: 300 },
        { key: 'width', valueCm: 400 },
      ],
      ext,
    );
    expect(samples).toEqual([
      { key: 'width', meters: 4, modelUnits: 8 },
      { key: 'length', meters: 3, modelUnits: 6 },
    ]);
  });

  it('uses a single side only when the room is clearly long', () => {
    expect(scaleSamples('room', [{ key: 'length', valueCm: 400 }], { long: 8, short: 7, height: 5 })).toEqual([]);
    expect(scaleSamples('room', [{ key: 'width', valueCm: 300 }], { long: 10, short: 5, height: 5 })).toEqual([
      { key: 'width', meters: 3, modelUnits: 5 },
    ]);
  });

  it('has no rule for stairs and only the width for facades', () => {
    expect(scaleSamples('stairs', [{ key: 'stairWidth', valueCm: 90 }], ext)).toEqual([]);
    expect(scaleSamples('facade', [{ key: 'facadeWidth', valueCm: 800 }], ext)).toEqual([
      { key: 'facadeWidth', meters: 8, modelUnits: 8 },
    ]);
  });

  it('takes the median and reports the spread', () => {
    const s = solveScale([
      { key: 'length', meters: 4, modelUnits: 8 },
      { key: 'width', meters: 3, modelUnits: 6 },
      { key: 'height', meters: 2.75, modelUnits: 5 },
    ]);
    expect(s.factor).toBeCloseTo(0.5);
    expect(s.spread).toBeCloseTo(0.1);
    expect(s.status).toBe('ESTIMATED');
  });

  it('is PENDING without tape values', () => {
    expect(solveScale([])).toEqual({ status: 'PENDING', factor: null, sources: [], spread: null });
  });
});

describe('analyze', () => {
  const room = () =>
    syntheticRoom({
      length: 4,
      width: 3,
      height: 2.5,
      boxes: [
        { x: 0.4, z: 0.3, sx: 1.2, sy: 0.8, sz: 0.6 },
        { x: -1.3, z: -1.2, sx: 1.0, sy: 2.0, sz: 0.6 },
      ],
      rotation: TILTED,
      scale: 0.37,
      offset: [5, -2, 8],
    });

  it('brings an unscaled, tilted reconstruction into room coordinates', () => {
    const { points, cameras } = room();
    const result = analyze({ points, cameras, kind: 'room', measures: TAPE });
    expect(result.scale.factor! * 0.37).toBeCloseTo(1, 1);
    expect(result.scale.spread!).toBeLessThan(0.05);
    expect(result.warnings).toEqual([]);
    expect(result.dimensions.length).toEqual({ valueCm: 400, status: 'MEASURED' });
    expect(result.outline[2][0] * 2).toBeCloseTo(4, 1);
    expect(result.outline[2][1] * 2).toBeCloseTo(3, 1);

    // The matrix maps a known corner of the floor to the floor (y = 0) at the room's edge.
    const m = result.matrix;
    const apply = (p: Vec3): Vec3 => [
      m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
      m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
      m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ];
    const corner = mulMatVec(TILTED, [2, 0, 1.5]).map((v, i) => v * 0.37 + [5, -2, 8][i]) as Vec3;
    const mapped = apply(corner);
    expect(Math.abs(mapped[1])).toBeLessThan(0.05);
    expect(Math.abs(mapped[0])).toBeCloseTo(2, 1);
    expect(Math.abs(mapped[2])).toBeCloseTo(1.5, 1);
  });

  it('finds the large furniture as boxes, stretching the wardrobe to its wall', () => {
    const { points, cameras } = room();
    const { objects } = analyze({ points, cameras, kind: 'room', measures: TAPE });
    expect(objects).toHaveLength(2);
    const sizes = objects.map((o) => [o.sx, o.sy, o.sz].map((v) => Math.round(v * 10) / 10));
    // Furniture may come out turned by 180°, so compare sizes, not positions.
    expect(sizes).toContainEqual([1.2, 0.8, 0.6]);
    const wardrobe = objects.find((o) => o.sy > 1.5)!;
    expect(wardrobe.sy).toBeGreaterThan(1.9);
    expect(Math.abs(wardrobe.z) + wardrobe.sz / 2).toBeCloseTo(1.5, 1); // touches the wall
    for (const o of objects) expect(o.status).toBe('ESTIMATED');
  });

  it('keeps measured sizes and marks everything else PENDING without a tape', () => {
    const { points, cameras } = room();
    const result = analyze({ points, cameras, kind: 'room', measures: [] });
    expect(result.scale.status).toBe('PENDING');
    expect(result.dimensions.height).toEqual({ valueCm: null, status: 'PENDING' });
    expect(result.objects).toEqual([]);
    expect(result.warnings).toEqual(['noScale']);
  });

  it('warns when the tape values disagree', () => {
    const { points, cameras } = room();
    const result = analyze({
      points,
      cameras,
      kind: 'room',
      measures: [...TAPE.slice(0, 2), { key: 'height', valueCm: 330 }],
    });
    expect(result.warnings).toContain('scaleDisagrees');
  });

  it('refuses a cloud too small to measure', () => {
    expect(() => analyze({ points: new Float32Array(9), cameras: [], kind: 'room', measures: [] })).toThrow();
  });
});

describe('detectObjects', () => {
  it('ignores clutter that is low or small', () => {
    const pts: number[] = [];
    for (let i = 0; i < 2000; i++) pts.push(Math.random() * 0.2, Math.random() * 0.2, Math.random() * 0.2); // 20 cm toy
    expect(detectObjects(new Float32Array(pts), 2, 1.5, 2.5)).toEqual([]);
  });

  /** A 4 × 3 m room's floor, minus a hidden rectangle, and the front of a wardrobe 0.6 m deep. */
  function frontOnly(floorBehindSeen: boolean): Float32Array {
    const rnd = random(5);
    const u = (a: number, b: number) => a + (b - a) * rnd();
    const pts: number[] = [];
    for (let i = 0; i < 12_000; i++) {
      const [x, z] = [u(-2, 2), u(-1.5, 1.5)];
      const hidden = x > -1.5 && x < -0.5 && z < -0.9;
      if (!hidden || floorBehindSeen) pts.push(x, u(0, 0.02), z);
    }
    for (let i = 0; i < 3000; i++) pts.push(u(-1.5, -0.5), u(0, 2), -0.9 + u(-0.01, 0.01));
    return new Float32Array(pts);
  }

  it('stretches furniture seen only from the front to the wall that hides the floor behind it', () => {
    const [wardrobe, ...rest] = detectObjects(frontOnly(false), 2, 1.5, 2.5);
    expect(rest).toEqual([]);
    expect(wardrobe.sx).toBeCloseTo(1, 1);
    expect(wardrobe.sy).toBeGreaterThan(1.9);
    expect(wardrobe.sz).toBeCloseTo(0.6, 1);
    expect(wardrobe.z - wardrobe.sz / 2).toBeCloseTo(-1.5, 2);
  });

  it('leaves a thin panel alone when the floor behind it is seen', () => {
    expect(detectObjects(frontOnly(true), 2, 1.5, 2.5)).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/floor-plan';
import { addWallPoints, wallSegments, wallTraceShape, wallTraceStep, type TracedWall } from '../src/wall-trace';

const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Walls marked in order round the room, two points each, from `inside`. */
function trace(pairs: [Vec2, Vec2][], inside: Vec2): TracedWall[] {
  let walls: TracedWall[] = [];
  for (const [a, b] of pairs) walls = addWallPoints(walls, a, b, inside).walls;
  return walls;
}

// A 4 × 3 m room, each wall marked away from its corners.
const BOX: [Vec2, Vec2][] = [
  [
    [0.5, 0],
    [3.5, 0],
  ],
  [
    [4, 0.5],
    [4, 2.5],
  ],
  [
    [3.5, 3],
    [0.5, 3],
  ],
  [
    [0, 2.5],
    [0, 0.5],
  ],
];
const OK = { state: 'ok' as const, point: [2, 2] as Vec2 };

describe('a room traced wall by wall', () => {
  it('closes a box from its four walls, with its corners where the walls meet', () => {
    const shape = wallTraceShape(trace(BOX, [2, 1.5]));
    expect(shape.closes).toBe(true);
    const want: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ];
    shape.outline!.forEach((c, i) => expect(near(c, want[i])).toBeLessThan(1e-6));
  });

  it('closes an L, whose walls facing the same way are told apart by their order', () => {
    const want: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ];
    // Each wall from corner k to k + 1, marked over its middle 60 %.
    const pairs = want.map((p, k): [Vec2, Vec2] => {
      const q = want[(k + 1) % want.length];
      const at = (s: number): Vec2 => [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s];
      return [at(0.2), at(0.8)];
    });
    const shape = wallTraceShape(trace(pairs, [1, 1]));
    expect(shape.closes).toBe(true);
    // The closing corner (between the last wall and the first) comes first.
    expect(shape.outline).toHaveLength(6);
    shape.outline!.forEach((c, i) => expect(near(c, want[i])).toBeLessThan(1e-6));
  });

  it('makes a wall 3° off square, and leaves a slanted one', () => {
    const turn = (p: Vec2, deg: number, about: Vec2): Vec2 => {
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const d = [p[0] - about[0], p[1] - about[1]];
      return [about[0] + c * d[0] - s * d[1], about[1] + s * d[0] + c * d[1]];
    };
    const pairs = BOX.map((pair, k) => (k === 1 ? (pair.map((p) => turn(p, 3, [4, 1.5])) as [Vec2, Vec2]) : pair));
    const corners = wallTraceShape(trace(pairs, [2, 1.5])).outline!;
    // Opposite sides come out the same length: square.
    const side = (i: number) => near(corners[i], corners[(i + 1) % 4]);
    expect(side(0)).toBeCloseTo(side(2), 6);
    expect(side(1)).toBeCloseTo(side(3), 6);
  });

  it('joins two more points of a wall to it, wherever it is in the order', () => {
    const first = trace(BOX, [2, 1.5]);
    const { walls, joined } = addWallPoints(first, [1, 0.01], [2, -0.01], [2, 1.5]);
    expect(joined).toBe(0);
    expect(walls).toHaveLength(4);
    expect(walls[0].points).toHaveLength(4);
    // The walls given are not changed.
    expect(first[0].points).toHaveLength(2);
  });

  it('asks for more of a wall marked over too short a stretch before closing', () => {
    const pairs = BOX.map((pair, k): [Vec2, Vec2] =>
      k === 0
        ? [
            [1.8, 0],
            [2.15, 0],
          ]
        : pair,
    );
    let walls = trace(pairs, [2, 1.5]);
    const shape = wallTraceShape(walls);
    expect(shape.closes).toBe(false);
    expect(shape.shortWalls).toEqual([{ wall: 0, spanM: expect.closeTo(0.35, 6), neededM: 1 }]);
    expect(wallTraceStep(walls, null, OK)).toMatchObject({
      message: 'plan.walls.short',
      values: { n: 1, m: '1.00' },
      canClose: false,
    });
    // Two more points near its other end: long enough.
    walls = addWallPoints(walls, [3.2, 0], [3.6, 0], [2, 1.5]).walls;
    expect(wallTraceShape(walls).closes).toBe(true);
  });

  it('says which two walls do not meet', () => {
    // The second wall runs on along the first, 50 cm further out: no corner between them.
    const walls = trace(
      [
        [
          [0.5, 0],
          [2, 0],
        ],
        [
          [2.5, -0.5],
          [3.5, -0.5],
        ],
      ],
      [2, 1.5],
    );
    expect(wallTraceShape(walls).problem).toEqual({ corner: 0, reason: 'parallel' });
    expect(wallTraceStep(walls, null, OK)).toMatchObject({ message: 'plan.walls.parallel', values: { a: 1, b: 2 } });
  });
});

describe('the step while tracing wall by wall', () => {
  it('asks for each wall’s two points in turn, far enough apart', () => {
    expect(wallTraceStep([], null, OK)).toEqual({
      message: 'plan.walls.first',
      values: { n: 1 },
      canMark: true,
      canClose: false,
    });
    expect(wallTraceStep([], [2, 0], { state: 'ok', point: [2.1, 0] })).toMatchObject({
      message: 'plan.walls.spread',
      values: { cm: 30 },
      canMark: false,
    });
    expect(wallTraceStep([], [2, 0], { state: 'ok', point: [3, 0] })).toMatchObject({
      message: 'plan.walls.second',
      values: { n: 1 },
      canMark: true,
    });
    const one = trace(BOX.slice(0, 1), [2, 1.5]);
    expect(wallTraceStep(one, null, OK)).toMatchObject({ message: 'plan.walls.next', values: { n: 2 } });
  });

  it('offers to close once the walls close the room, and stops marking off the floor', () => {
    const walls = trace(BOX, [2, 1.5]);
    expect(wallTraceStep(walls, null, OK)).toMatchObject({
      message: 'plan.walls.close',
      canMark: true,
      canClose: true,
    });
    // A point taken for a fifth wall: closing waits for it.
    expect(wallTraceStep(walls, [1, 1], { state: 'ok', point: [2, 2] }).canClose).toBe(false);
    expect(wallTraceStep(walls, null, { state: 'up', point: null })).toMatchObject({
      message: 'plan.guide.down',
      canMark: false,
      canClose: true,
    });
    expect(wallTraceStep([], null, { state: 'far', point: null }).message).toBe('plan.guide.far');
  });
});

describe('the walls as drawn while tracing', () => {
  /** Whether a segment runs between two points, either way round. */
  const between = (seg: [Vec2, Vec2], p: Vec2, q: Vec2) =>
    Math.min(Math.max(near(seg[0], p), near(seg[1], q)), Math.max(near(seg[0], q), near(seg[1], p)));

  it('runs each wall between its corners, or a little past its points where none is known', () => {
    const two = trace(BOX.slice(0, 2), [2, 1.5]);
    const [first, second] = wallSegments(two, wallTraceShape(two));
    // The first wall: from 50 cm before its first point to the corner with the second.
    expect(between(first, [0, 0], [4, 0])).toBeLessThan(1e-6);
    expect(between(second, [4, 0], [4, 3])).toBeLessThan(1e-6);
    const box = trace(BOX, [2, 1.5]);
    const sides = wallSegments(box, wallTraceShape(box));
    expect(between(sides[3], [0, 3], [0, 0])).toBeLessThan(1e-6);
  });
});

import { describe, expect, it } from 'vitest';
import { columnFrom, columnSides, parseColumns, type Point } from '../src/plan-columns';

/** A 4 × 3 m room. */
const ROOM: Point[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];

function expectCorners(actual: readonly Point[], expected: readonly Point[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((p, i) => {
    expect(p[0]).toBeCloseTo(expected[i][0], 6);
    expect(p[1]).toBeCloseTo(expected[i][1], 6);
  });
}

describe('columnFrom', () => {
  it('fills a corner of the room from its one tapped corner', () => {
    const shape = columnFrom([[3.6, 2.7]], ROOM);
    expect(shape).toMatchObject({ ok: true, kind: 'corner' });
    if (!shape.ok) return;
    // From the room's corner (4, 3) along both walls to the tap.
    expectCorners(shape.column.corners, [
      [4, 3],
      [4, 2.7],
      [3.6, 2.7],
      [3.6, 3],
    ]);
    const [a, b] = columnSides(shape.column);
    expect(a).toBeCloseTo(0.3, 6);
    expect(b).toBeCloseTo(0.4, 6);
  });

  it('follows the walls of a corner that is not square', () => {
    // A corner of 60° at the origin: one wall along x, the other at 60°.
    const room: Point[] = [
      [0, 0],
      [4, 0],
      [2, 3.46],
    ];
    const tap: Point = [0.5, 0.2];
    const shape = columnFrom([tap], room);
    expect(shape.ok).toBe(true);
    if (!shape.ok) return;
    const [c, q1, p, q2] = shape.column.corners;
    expect(c).toEqual([0, 0]);
    // Each face runs parallel to the other wall: a parallelogram.
    expect(p[0] - q1[0]).toBeCloseTo(q2[0] - c[0], 6);
    expect(p[1] - q1[1]).toBeCloseTo(q2[1] - c[1], 6);
    expect(p).toEqual(tap);
  });

  it('runs a column along a wall from its two tapped corners', () => {
    const shape = columnFrom(
      [
        [1.5, 0.3],
        [1.9, 0.3],
      ],
      ROOM,
    );
    expect(shape).toMatchObject({ ok: true, kind: 'wall' });
    if (!shape.ok) return;
    expectCorners(shape.column.corners, [
      [1.5, 0],
      [1.5, 0.3],
      [1.9, 0.3],
      [1.9, 0],
    ]);
  });

  it('takes a column standing on its own from three corners', () => {
    const shape = columnFrom(
      [
        [2, 1],
        [2.3, 1],
        [2.3, 1.3],
      ],
      ROOM,
    );
    expect(shape).toMatchObject({ ok: true, kind: 'free' });
    if (!shape.ok) return;
    expectCorners(shape.column.corners, [
      [2, 1],
      [2.3, 1],
      [2.3, 1.3],
      [2, 1.3],
    ]);
  });

  it('refuses taps too far from any wall, too close together, too long or in a line', () => {
    expect(columnFrom([[2, 1.5]], ROOM)).toEqual({ ok: false, reason: 'far' });
    expect(
      columnFrom(
        [
          [2, 1.5],
          [2.4, 1.5],
        ],
        ROOM,
      ),
    ).toEqual({ ok: false, reason: 'far' });
    expect(columnFrom([[3.97, 2.7]], ROOM)).toEqual({ ok: false, reason: 'small' });
    expect(
      columnFrom(
        [
          [0.5, 0.3],
          [3.5, 0.3],
        ],
        ROOM,
      ),
    ).toEqual({ ok: false, reason: 'big' });
    expect(
      columnFrom(
        [
          [1, 1],
          [1.3, 1.05],
          [1.6, 1.1],
        ],
        ROOM,
      ),
    ).toEqual({ ok: false, reason: 'angle' });
  });
});

describe('parseColumns', () => {
  it('keeps well formed columns and drops damaged ones', () => {
    const good = {
      corners: [
        [0, 0],
        [0.4, 0],
        [0.4, 0.4],
        [0, 0.4],
      ],
    };
    expect(
      parseColumns([
        good,
        { corners: [[0, 0]] },
        {
          corners: [
            [0, 0],
            [1, 0],
            [1, 'x'],
            [0, 1],
          ],
        },
        null,
      ]),
    ).toEqual([good]);
    expect(parseColumns('x')).toEqual([]);
  });
});

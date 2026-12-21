import { describe, expect, it } from 'vitest';
import { anchorHold, ANCHORS, followAnchors } from '../src/anchor-follow';
import type { Vec3 } from '../src/hull';

/** A 4 × 3 m room's corners on a floor 1.4 m below the session's origin. */
const ROOM: Vec3[] = [
  [0, -1.4, 0],
  [4, -1.4, 0],
  [4, -1.4, 3],
  [0, -1.4, 3],
];

/** The room as the session sees it after a correction: turned `deg` about the origin, then shifted. */
function corrected(points: readonly Vec3[], deg: number, [dx, dy, dz]: Vec3): Vec3[] {
  const a = (deg * Math.PI) / 180;
  return points.map(([x, y, z]): Vec3 => [
    x * Math.cos(a) - z * Math.sin(a) + dx,
    y + dy,
    x * Math.sin(a) + z * Math.cos(a) + dz,
  ]);
}

function expectNear(actual: readonly Vec3[], expected: readonly Vec3[], digits = 6) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((p, i) => p.forEach((v, k) => expect(v).toBeCloseTo(expected[i][k], digits)));
}

describe('followAnchors', () => {
  it('puts every point where its anchor is now', () => {
    const now = corrected(ROOM, 2, [0.1, 0.02, -0.05]);
    const followed = followAnchors(ROOM, now);
    expectNear(followed.points, now);
    expect(followed.dy).toBeCloseTo(0.02, 6);
  });

  it('moves a point without a tracked anchor with the others, turned and shifted', () => {
    const truth = corrected(ROOM, 3, [0.2, 0, 0.1]);
    // The last corner's anchor is not tracked this frame (or not made yet).
    const followed = followAnchors(ROOM, [truth[0], truth[1], truth[2], null]);
    expectNear(followed.points, truth);
  });

  it('only shifts the points with one tracked anchor', () => {
    const followed = followAnchors(ROOM, [[0.3, -1.4, -0.2], null, null, null]);
    expectNear(followed.points, corrected(ROOM, 0, [0.3, 0, -0.2]));
  });

  it('takes no turn from two anchors too close together', () => {
    const points: Vec3[] = [
      [0, 0, 0],
      [0.1, 0, 0],
      [2, 0, 0],
    ];
    // The two close anchors seem to turn a lot: a shake of their positions, not a turn of the room.
    const followed = followAnchors(points, [[0, 0, 0], [0.1, 0, 0.05], null]);
    expect(followed.points[2][0]).toBeCloseTo(2, 6);
    expect(followed.points[2][2]).toBeCloseTo(0.025, 6);
  });

  it('leaves the points where they were when no anchor is tracked', () => {
    const followed = followAnchors(ROOM, [null, null, null, null]);
    expectNear(followed.points, ROOM);
    expect(followed.dy).toBe(0);
    expect(followed.points[0]).not.toBe(ROOM[0]);
  });
});

describe('anchorHold', () => {
  it('leaves the old checks when no anchor was made', () => {
    expect(anchorHold(0, 0, 0)).toBe('none');
  });

  it('holds while two anchors are tracked, or the only one made', () => {
    expect(anchorHold(5, 2, 0)).toBe('held');
    expect(anchorHold(1, 1, 0)).toBe('held');
  });

  it('waits a moment for anchors to be found again, then calls the outline slipped', () => {
    expect(anchorHold(5, 1, ANCHORS.settleMs - 1)).toBe('settling');
    expect(anchorHold(5, 1, ANCHORS.settleMs)).toBe('slipped');
    expect(anchorHold(2, 0, ANCHORS.settleMs * 2)).toBe('slipped');
  });
});

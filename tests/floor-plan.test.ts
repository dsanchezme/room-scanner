import { describe, expect, it } from 'vitest';
import type { ArPlace, ArRay } from '../src/ar';
import type { Vec3 } from '../src/hull';
import {
  aimAtCornerTop,
  aimOnFloor,
  aimOnWalls,
  archCurve,
  cornerAction,
  cornerFromSights,
  cornerFromWalls,
  wallPickStep,
  floorHeight,
  heightAlongWall,
  onOneWall,
  openingAction,
  openingBetween,
  openingEnds,
  openingFrom,
  openingOutline,
  openingShape,
  parseOpening,
  parsePlan,
  PLAN,
  planExtent,
  planFacts,
  planGuide,
  realign,
  realignment,
  screenPoint,
  segmentOnScreen,
  selfCrossing,
  signedArea,
  toPlan,
  topUnder,
  trackingJumped,
  wallLengths,
  type PlanGuideInput,
  type Vec2,
  type WallAim,
} from '../src/floor-plan';

/** A ray from `from` towards `to`. */
function rayTo(from: Vec3, to: Vec3): ArRay {
  const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const n = Math.hypot(...d);
  return { origin: from, direction: [d[0] / n, d[1] / n, d[2] / n] };
}

/** A pose at `c` looking along heading `headingDeg` (clockwise from −Z) and `pitchDeg`, with a 90° lens. */
function place(c: Vec3, headingDeg: number, pitchDeg = 0): ArPlace {
  const [h, p] = [(headingDeg * Math.PI) / 180, (pitchDeg * Math.PI) / 180];
  const forward = [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
  const right = [Math.cos(h), 0, Math.sin(h)];
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return {
    view: [...right, 0, ...up, 0, ...forward.map((v) => -v), 0, ...c, 1],
    projection: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0],
  };
}

/** Takes a room's corners the way the screen does: rays from a phone held at 1.4 m to each corner. */
function takeCorners(corners: Vec2[], floorY = -0.2, offset: Vec3 = [0, 0, 0]): Vec3[] {
  const camera: Vec3 = [offset[0], floorY + 1.4, offset[2]];
  return corners.map(([x, z]) => {
    const target: Vec3 = [x + offset[0], floorY, z + offset[2]];
    // Stand a metre from the corner, towards the middle of the room, as a user would.
    const from: Vec3 = [
      camera[0] + (target[0] - camera[0]) * 0.6,
      camera[1],
      camera[2] + (target[2] - camera[2]) * 0.6,
    ];
    const aim = aimOnFloor(rayTo(from, target), floorY);
    if (!aim.usable) throw new Error('corner not usable');
    return aim.point;
  });
}

const RECT: Vec2[] = [
  [-2, -1.5],
  [2, -1.5],
  [2, 1.5],
  [-2, 1.5],
];
// An L: 5 × 4 m with a 2 × 2 m corner cut out (area 16 m²).
const L_SHAPE: Vec2[] = [
  [0, 0],
  [5, 0],
  [5, 2],
  [3, 2],
  [3, 4],
  [0, 4],
];

describe('finding the floor', () => {
  it('takes a surface well below the phone as the floor', () => {
    expect(floorHeight([0, 1.4, 0], [0.3, -0.05, -1])).toBe(-0.05);
  });

  it('does not take a table or a bed for the floor', () => {
    expect(floorHeight([0, 1.4, 0], [0, 0.7, -1])).toBeNull();
    expect(floorHeight([0, 1.4, 0], null)).toBeNull();
  });
});

describe('aiming at the floor', () => {
  it('finds where the aim meets the floor', () => {
    const aim = aimOnFloor(rayTo([0, 1.5, 0], [0, 0, -1.5]), 0);
    expect(aim.usable).toBe(true);
    expect(aim.point![0]).toBeCloseTo(0);
    expect(aim.point![2]).toBeCloseTo(-1.5);
  });

  it('asks to aim lower when the aim is level or up', () => {
    expect(aimOnFloor(rayTo([0, 1.5, 0], [0, 1.5, -2]), 0)).toEqual({ point: null, usable: false, reason: 'up' });
  });

  it('refuses a corner too far away to aim at precisely', () => {
    // 10° down from 1.5 m meets the floor about 8.5 m away.
    const down = Math.tan((10 * Math.PI) / 180);
    const aim = aimOnFloor(rayTo([0, 1.5, 0], [0, 1.5 - down, -1]), 0);
    expect(aim).toMatchObject({ usable: false, reason: 'far' });
  });
});

describe('taking corners', () => {
  const taken: Vec3[] = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 0, 3],
  ];

  it('adds a corner away from the last one', () => {
    expect(cornerAction(taken, [0, 0, 3])).toBe('add');
  });

  it('ignores a second tap on the same spot', () => {
    expect(cornerAction(taken, [4.05, 0, 3.05])).toBe('tooClose');
  });

  it('closes the outline back at the first corner, once there are three', () => {
    expect(cornerAction(taken, [0.1, 0, 0.1])).toBe('close');
    // With two corners there is no outline to close yet: it is just another corner.
    expect(cornerAction(taken.slice(0, 2), [0.1, 0, 0.1])).toBe('add');
  });

  it('stops at the most corners a plan may have', () => {
    const many: Vec3[] = Array.from({ length: PLAN.maxCorners }, (_, i) => [i, 0, (i % 2) * 5]);
    expect(cornerAction(many, [100, 0, 100])).toBe('full');
  });
});

describe('a plan from the corners', () => {
  it('measures a rectangular room', () => {
    const plan = toPlan(takeCorners(RECT), 2.5, [], 1);
    const facts = planFacts(plan);
    expect(facts.wallsCm).toEqual([400, 300, 400, 300]);
    expect(facts.areaM2).toBe(12);
    expect(facts.perimeterCm).toBe(1400);
    expect(facts).toMatchObject({ lengthCm: 400, widthCm: 300, heightCm: 250, crossed: false, doors: 0, windows: 0 });
  });

  it('puts the first corner at the origin and the first wall along x, wherever the session started', () => {
    const plan = toPlan(takeCorners(RECT, 0.3, [7, 0, -3]), null);
    expect(plan.corners[0]).toEqual([0, 0]);
    expect(plan.corners[1][0]).toBeCloseTo(4, 3);
    expect(plan.corners[1][1]).toBeCloseTo(0, 3);
    expect(plan.heightM).toBeNull();
  });

  it('keeps the same sizes when the room is turned in the session', () => {
    const turn = (deg: number) => {
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      return L_SHAPE.map(([x, y]) => [x * c - y * s, x * s + y * c] as Vec2);
    };
    const a = planFacts(toPlan(takeCorners(turn(0)), null));
    const b = planFacts(toPlan(takeCorners(turn(37)), null));
    expect(b.wallsCm).toEqual(a.wallsCm);
    expect(b.areaM2).toBe(16);
    expect(b.lengthCm).toBe(500);
    expect(b.widthCm).toBe(400);
  });

  it('measures an L-shaped room', () => {
    const facts = planFacts(toPlan(takeCorners(L_SHAPE), 2.4));
    expect(facts.wallsCm).toEqual([500, 200, 200, 200, 300, 400]);
    expect(facts.areaM2).toBe(16);
    expect(facts.crossed).toBe(false);
  });

  it('needs three corners', () => {
    expect(() => toPlan(takeCorners(RECT.slice(0, 2)), null)).toThrow();
  });

  it('tells corners taken out of order (walls that cross)', () => {
    expect(selfCrossing([RECT[0], RECT[2], RECT[1], RECT[3]])).toBe(true);
    expect(selfCrossing(L_SHAPE)).toBe(false);
  });

  it('gives the area the sign of the winding and the walls their lengths', () => {
    expect(signedArea(RECT)).toBe(12);
    expect(signedArea([...RECT].reverse())).toBe(-12);
    expect(wallLengths(RECT)).toEqual([4, 3, 4, 3]);
    expect(planExtent(RECT)).toEqual({ lengthM: 4, widthM: 3 });
  });
});

describe('the ceiling height', () => {
  const room: Vec3[] = RECT.map(([x, z]) => [x, 0, z]);

  it('is where the aim meets the wall it points at', () => {
    const hit = aimOnWalls(rayTo([0, 1.4, 0], [2, 2.5, 0.5]), room, 0)!;
    expect(hit.wall).toBe(1); // from (2, −1.5) to (2, 1.5)
    expect(hit.heightM).toBeCloseTo(2.5);
    expect(hit.alongM).toBeCloseTo(2);
  });

  it('takes the nearest wall along the aim', () => {
    const hit = aimOnWalls(rayTo([1.5, 1.4, 0], [2, 2.6, 0]), room, 0)!;
    expect(hit.wall).toBe(1);
    expect(hit.heightM).toBeCloseTo(2.6);
  });

  it('meets no wall when aiming straight up', () => {
    expect(aimOnWalls({ origin: [0, 1.4, 0], direction: [0, 1, 0] }, room, 0)).toBeNull();
  });

  it('meets no wall when the walls are all behind the aim', () => {
    expect(aimOnWalls(rayTo([5, 1.4, 0], [6, 2, 0]), room, 0)).toBeNull();
  });
});

describe('doors and windows', () => {
  const at = (wall: number, alongM: number, heightM: number): WallAim => ({ wall, alongM, heightM, point: [0, 0, 0] });

  it('makes a door from two opposite corners, standing on the floor', () => {
    expect(openingFrom(at(0, 1.8, 2.05), at(0, 0.98, 0.04), 'door')).toEqual({
      kind: 'door',
      wall: 0,
      fromM: 0.98,
      toM: 1.8,
      bottomM: 0,
      topM: 2.05,
    });
  });

  it('keeps a window’s sill height', () => {
    expect(openingFrom(at(2, 1, 0.9), at(2, 2.2, 2.1), 'window')).toMatchObject({ bottomM: 0.9, topM: 2.1 });
  });

  // Walls: 0 runs (−2, −1.5) → (2, −1.5), 1 runs (2, −1.5) → (2, 1.5), 2 and 3 back round; 4, 3, 4 and 3 m.
  const room: Vec3[] = RECT.map(([x, z]) => [x, 0, z]);

  it('asks for the second corner on the same wall, and away from the first', () => {
    const first = at(1, 1, 0.9);
    expect(openingAction(null, first, room, 'window', 0)).toBe('start');
    expect(openingAction(first, at(2, 1.5, 2), room, 'window', 0)).toBe('otherWall');
    expect(openingAction(first, at(1, 1.05, 0.95), room, 'window', 0)).toBe('tooSmall');
    expect(openingAction(first, at(1, 2, 2), room, 'window', 0)).toBe('finish');
    expect(openingAction(null, first, room, 'door', PLAN.maxOpenings)).toBe('full');
  });

  it('takes a door that ends at a corner, when the aim lands on the next wall', () => {
    // From 3 m along wall 0 to its end at the corner; the aim at the corner met wall 1 just past it.
    const first = at(0, 3, 2.1);
    const atCorner = at(1, 0.1, 0.02);
    expect(openingAction(first, atCorner, room, 'door', 0)).toBe('finish');
    expect(openingBetween(first, atCorner, room, 'door')).toEqual({
      kind: 'door',
      wall: 0,
      fromM: 3,
      toM: 4,
      bottomM: 0,
      topM: 2.1,
    });
  });

  it('takes a window that starts at a corner, when its first aim landed on the wall before', () => {
    // The first aim, at the corner, met wall 0 near its end; the window is on wall 1.
    const first = at(0, 3.85, 2);
    const second = at(1, 1.2, 1);
    const [a, b] = onOneWall(first, second, room)!;
    expect(a).toMatchObject({ wall: 1, alongM: 0, heightM: 2 });
    expect(a.point).toEqual([2, 2, -1.5]);
    expect(b).toBe(second);
    expect(openingBetween(first, second, room, 'window')).toMatchObject({ wall: 1, fromM: 0, toM: 1.2 });
  });

  it('works round the last corner too (the last wall and the first)', () => {
    // Wall 3 runs (−2, 1.5) → (−2, −1.5): its end is the first corner, where wall 0 starts.
    expect(openingBetween(at(0, 1, 2), at(3, 2.9, 0), room, 'door')).toMatchObject({ wall: 0, fromM: 0, toM: 1 });
  });

  it('refuses two walls far from the corner they share, or walls that do not meet', () => {
    expect(onOneWall(at(0, 2, 2), at(1, 1, 1), room)).toBeNull();
    expect(onOneWall(at(0, 3.9, 2), at(2, 0.1, 1), room)).toBeNull();
  });

  it('outlines an opening on its wall in the session, for drawing it', () => {
    const room: Vec3[] = RECT.map(([x, z]) => [x, -0.2, z]);
    const outline = openingOutline(room, -0.2, openingFrom(at(1, 1, 0.9), at(1, 2, 2.1), 'window'));
    expect(outline.map((p) => p.map((v) => Math.round(v * 100) / 100))).toEqual([
      [2, 0.7, -0.5],
      [2, 0.7, 0.5],
      [2, 1.9, 0.5],
      [2, 1.9, -0.5],
    ]);
  });

  it('places an opening on its wall in the plan', () => {
    const plan = toPlan(takeCorners(RECT), 2.5, [openingFrom(at(1, 1, 0), at(1, 1.9, 2), 'door')]);
    const [a, b] = openingEnds(plan.corners, plan.openings[0]);
    expect(a[0]).toBeCloseTo(4, 3);
    expect(a[1]).toBeCloseTo(1, 3);
    expect(b[1]).toBeCloseTo(1.9, 3);
    expect(planFacts(plan)).toMatchObject({ doors: 1, windows: 0, arches: 0 });
  });
});

describe('arches', () => {
  const at = (wall: number, alongM: number, heightM: number): WallAim => ({ wall, alongM, heightM, point: [0, 0, 0] });
  const room: Vec3[] = RECT.map(([x, z]) => [x, 0, z]);
  const round = { kind: 'arch', top: 'round' } as const;

  it('stands a flat arch on the floor, like a door', () => {
    expect(openingFrom(at(0, 1, 0.05), at(0, 2.2, 2.1), 'arch')).toEqual({
      kind: 'arch',
      wall: 0,
      fromM: 1,
      toM: 2.2,
      bottomM: 0,
      topM: 2.1,
    });
    expect(openingFrom(at(0, 1, 0.05), at(0, 2.2, 2.1), { kind: 'arch', top: 'flat' })).not.toHaveProperty('top');
  });

  it('takes a round top as a semicircle over the springing point aimed at', () => {
    // Foot at 1 m, the far side's springing point at 2.2 m along and 2 m up: a 1.2 m semicircle.
    expect(openingFrom(at(0, 1, 0.05), at(0, 2.2, 2), round)).toEqual({
      kind: 'arch',
      wall: 0,
      fromM: 1,
      toM: 2.2,
      bottomM: 0,
      topM: 2.6,
      top: 'round',
      riseM: 0.6,
    });
  });

  it('lowers a round top to a segmental arch under a low ceiling, or flat when nothing is left', () => {
    expect(openingFrom(at(0, 1, 0), at(0, 2.2, 2), round, 2.4)).toMatchObject({ topM: 2.4, riseM: 0.4 });
    const flat = openingFrom(at(0, 1, 0), at(0, 2.2, 2.38), round, 2.4);
    expect(flat).toMatchObject({ topM: 2.38 });
    expect(flat).not.toHaveProperty('riseM');
  });

  it('keeps a top under a ceiling', () => {
    expect(topUnder(2, undefined, 2.5)).toEqual({ top: 2 });
    expect(topUnder(2.6, undefined, 2.5)).toEqual({ top: 2.5 });
    expect(topUnder(2.6, 0.6, 3)).toEqual({ top: 2.6, rise: 0.6 });
    expect(topUnder(2.6, 0.6, 2.3)).toEqual({ top: 2.3, rise: expect.closeTo(0.3, 9) });
    expect(topUnder(2.6, 0.6, 2.02)).toEqual({ top: 2 });
    expect(topUnder(2.6, 0.6, 1.8)).toEqual({ top: 1.8 });
  });

  it('asks the ceiling over the opening when it is known', () => {
    // A sloping ceiling over wall 0: 2.4 m at its start, 2.8 m at its end; the lower end counts.
    const ceilingAt = (_wall: number, alongM: number) => 2.4 + 0.1 * alongM;
    const arch = openingBetween(at(0, 1, 0), at(0, 2.2, 2), room, round, PLAN, ceilingAt)!;
    expect(arch).toMatchObject({ topM: 2.5, riseM: 0.5 });
    expect(openingBetween(at(0, 1, 0), at(0, 2.2, 2), room, round, PLAN, () => null)).toMatchObject({ riseM: 0.6 });
  });

  it('draws a round top as a curve from the far springing point to the near one', () => {
    const shape = openingShape({ fromM: 1, toM: 2, bottomM: 0, topM: 2.5, riseM: 0.5 });
    expect(shape.slice(0, 3)).toEqual([
      [1, 0],
      [2, 0],
      [2, 2],
    ]);
    expect(shape.at(-1)).toEqual([1, 2]);
    // 18 steps of 10° over a semicircle: 19 points, every one on the circle, the crown in the middle.
    expect(shape).toHaveLength(2 + 19);
    for (const [s, y] of shape.slice(2)) expect(Math.hypot(s - 1.5, y - 2)).toBeCloseTo(0.5, 9);
    expect(shape[2 + 9][0]).toBeCloseTo(1.5, 9);
    expect(shape[2 + 9][1]).toBeCloseTo(2.5, 9);
    // Counter-clockwise (along to the right, height up): a positive area.
    let area = 0;
    shape.forEach((p, k) => {
      const q = shape[(k + 1) % shape.length];
      area += p[0] * q[1] - q[0] * p[1];
    });
    expect(area / 2).toBeGreaterThan(2);
    // A flat top is the four corners.
    expect(openingShape({ fromM: 1, toM: 2, bottomM: 0, topM: 2 })).toHaveLength(4);
  });

  it('draws a segmental top through both springing points and the crown', () => {
    const curve = archCurve(0, 1.2, 1.9, 0.3);
    expect(curve[0]).toEqual([1.2, 1.9]);
    expect(curve.at(-1)).toEqual([0, 1.9]);
    const crown = Math.max(...curve.map((p) => p[1]));
    expect(crown).toBeLessThanOrEqual(2.2 + 1e-9);
    expect(crown).toBeGreaterThan(2.19);
    // Steps of at most 10°: the arc sweeps 2·asin(0.6 / 0.75) ≈ 106°, so 11 steps.
    expect(curve).toHaveLength(12);
  });

  it('outlines a round arch over the camera with its curve', () => {
    const outline = openingOutline(room, 0, openingFrom(at(0, 1, 0), at(0, 2, 2), round));
    expect(outline).toHaveLength(2 + 19);
    // Wall 0 runs along +x at z = −1.5 from x = −2: the crown is over its middle.
    const crown = outline[2 + 9];
    expect(crown[0]).toBeCloseTo(-0.5, 9);
    expect(crown[1]).toBeCloseTo(2.5, 9);
    expect(crown[2]).toBeCloseTo(-1.5, 9);
  });

  it('guides an arch from its foot, then to where its curve starts', () => {
    const input: PlanGuideInput = {
      phase: 'openings',
      tracking: true,
      corners: 4,
      aim: null,
      action: null,
      heightM: null,
      opening: 'start',
    };
    expect(planGuide(input).message).toBe('plan.guide.openingStart');
    expect(planGuide({ ...input, style: { kind: 'arch' } }).message).toBe('plan.guide.archStart');
    expect(planGuide({ ...input, style: round, opening: 'finish' })).toMatchObject({
      message: 'plan.guide.archSpring',
      canTap: true,
    });
    expect(planGuide({ ...input, style: { kind: 'arch', top: 'flat' }, opening: 'finish' }).message).toBe(
      'plan.guide.openingEnd',
    );
  });

  it('reads back a semicircle over an odd number of millimeters as round', () => {
    // 0.901 m wide: the rise, 0.4505 m, is kept to the millimeter, maybe just over half the width.
    for (const width of [0.901, 0.903, 1.257]) {
      const arch = openingFrom(at(0, 1, 0), at(0, 1 + width, 2), round);
      expect(arch.top).toBe('round');
      expect(parseOpening(JSON.parse(JSON.stringify(arch)), 4)).toEqual(arch);
    }
  });

  it('counts arches in the plan', () => {
    const plan = toPlan(takeCorners(RECT), 2.5, [openingFrom(at(1, 1, 0), at(1, 2, 2), round)]);
    expect(planFacts(plan)).toMatchObject({ doors: 0, windows: 0, arches: 1 });
  });
});

describe('reading a stored plan', () => {
  const plan = toPlan(takeCorners(RECT), 2.5, [{ kind: 'window', wall: 0, fromM: 1, toM: 2, bottomM: 1, topM: 2 }], 5);

  it('reads back what was stored', () => {
    expect(parsePlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
  });

  it('reads plans drawn before doors and windows existed', () => {
    const old: Record<string, unknown> = { ...plan };
    delete old.openings;
    expect(parsePlan(old)?.openings).toEqual([]);
  });

  it('drops a damaged opening but keeps the plan', () => {
    const damaged = {
      ...plan,
      openings: [...plan.openings, { kind: 'door', wall: 9, fromM: 0, toM: 1, bottomM: 0, topM: 2 }],
    };
    expect(parsePlan(damaged)?.openings).toEqual(plan.openings);
  });

  it.each([
    null,
    'plan',
    { ...plan, corners: [[0, 0]] },
    {
      ...plan,
      corners: [
        [0, 0],
        [1, 'x'],
        [1, 1],
      ],
    },
    { ...plan, source: 'tape' },
    { ...plan, createdAt: 'yesterday' },
  ])('refuses a damaged plan (%#)', (value) => {
    expect(parsePlan(value)).toBeNull();
  });

  it('reads arches back, round or flat, and a plan from before arches as it was', () => {
    const arch = { kind: 'arch', wall: 1, fromM: 1, toM: 2, bottomM: 0, topM: 2.5, top: 'round', riseM: 0.5 };
    const stored = { ...plan, openings: [...plan.openings, arch] };
    expect(parsePlan(JSON.parse(JSON.stringify(stored)))?.openings).toEqual([...plan.openings, arch]);
    // A window from before arches: no top, no rise.
    expect(parsePlan(JSON.parse(JSON.stringify(plan)))?.openings[0]).not.toHaveProperty('top');
  });

  it('keeps a damaged round top as a flat one, never dropping the opening', () => {
    const base = { kind: 'arch', wall: 0, fromM: 1, toM: 2, bottomM: 0, topM: 2.5 };
    const flat = { ...base };
    expect(parseOpening({ ...base, top: 'round', riseM: 0.5 }, 4)).toEqual({ ...base, top: 'round', riseM: 0.5 });
    // Rising more than a semicircle, nothing, not a number, or on a window.
    expect(parseOpening({ ...base, top: 'round', riseM: 0.8 }, 4)).toEqual(flat);
    expect(parseOpening({ ...base, top: 'round' }, 4)).toEqual(flat);
    expect(parseOpening({ ...base, top: 'round', riseM: 'high' }, 4)).toEqual(flat);
    expect(parseOpening({ ...base, top: 'pointed', riseM: 0.5 }, 4)).toEqual(flat);
    expect(parseOpening({ ...base, kind: 'window', top: 'round', riseM: 0.5 }, 4)).toEqual({ ...base, kind: 'window' });
    // Too large for a walk's trace, or a kind not known.
    expect(parseOpening({ ...base, toM: 120 }, 4, 100)).toBeNull();
    expect(parseOpening({ ...base, kind: 'skylight' }, 4)).toBeNull();
  });
});

describe('drawing the outline over the camera', () => {
  const ahead = place([0, 1.4, 0], 0);

  it('shows a point straight ahead in the middle of the view', () => {
    const p = screenPoint(ahead, [0, 1.4, -3])!;
    expect(p.x).toBeCloseTo(0.5);
    expect(p.y).toBeCloseTo(0.5);
    expect(screenPoint(ahead, [0, 1.4, 3])).toBeNull();
  });

  it('cuts a wall where it passes behind the camera', () => {
    const seg = segmentOnScreen(ahead, [0, 0, -2], [0, 0, 2])!;
    expect(seg).not.toBeNull();
    for (const p of seg) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    expect(seg[0].y).toBeCloseTo(0.5 + 1.4 / 2 / 2); // (0, 0, −2): 1.4 m below, 2 m ahead
  });

  it('draws nothing of a wall wholly behind the camera', () => {
    expect(segmentOnScreen(ahead, [-1, 0, 1], [1, 0, 2])).toBeNull();
  });
});

describe('what the screen says', () => {
  const base: PlanGuideInput = {
    phase: 'corners',
    tracking: true,
    corners: 0,
    aim: { point: [0, 0, -1], usable: true },
    action: 'add',
    heightM: null,
    opening: null,
  };

  it('walks through a corner taken from its walls', () => {
    const walls = (picks: number, extra: Partial<NonNullable<PlanGuideInput['walls']>> = {}) => ({
      ...base,
      corners: 2,
      walls: { step: wallPickStep(true, picks), tooClose: false, corner: null, ...extra },
    });
    expect(planGuide(walls(0))).toMatchObject({ message: 'plan.guide.wallComing', canTap: true });
    expect(planGuide(walls(1))).toMatchObject({ message: 'plan.guide.wallNext', canTap: true });
    expect(planGuide(walls(1, { tooClose: true }))).toMatchObject({ message: 'plan.guide.wallSpread', canTap: false });
    expect(planGuide({ ...walls(1), aim: { point: [0, 0, -9], usable: false, reason: 'far' } }).canTap).toBe(false);
    const usable = { point: [2, 0, -1.5] as Vec3, usable: true as const };
    expect(planGuide(walls(2, { corner: usable }))).toMatchObject({ message: 'plan.guide.wallAgain', canTap: true });
    expect(planGuide({ ...walls(2, { corner: usable }), action: 'close' })).toMatchObject({ closes: true });
    expect(planGuide(walls(2, { corner: { point: null, usable: false, reason: 'narrow' } }))).toMatchObject({
      message: 'plan.guide.wallTurn',
      canTap: false,
    });
  });

  it('asks to move the phone while tracking is lost', () => {
    expect(planGuide({ ...base, tracking: false })).toEqual({
      message: 'plan.guide.tracking',
      canTap: false,
      closes: false,
    });
  });

  it('asks to point at the floor first', () => {
    expect(planGuide({ ...base, phase: 'floor' }).message).toBe('plan.guide.floor');
  });

  it('guides through the corners and closing', () => {
    expect(planGuide(base)).toMatchObject({ message: 'plan.guide.first', canTap: true });
    expect(planGuide({ ...base, corners: 2 })).toMatchObject({ message: 'plan.guide.next', canTap: true });
    expect(planGuide({ ...base, corners: 3, action: 'close' })).toMatchObject({ closes: true, canTap: true });
    expect(planGuide({ ...base, corners: 3, action: 'tooClose' })).toMatchObject({ canTap: false });
    expect(planGuide({ ...base, corners: 2, found: true })).toMatchObject({
      message: 'plan.guide.found',
      canTap: true,
    });
    expect(planGuide({ ...base, corners: 3, found: true, action: 'close' })).toMatchObject({ closes: true });
    expect(planGuide({ ...base, aim: { point: null, usable: false, reason: 'up' } }).message).toBe('plan.guide.down');
    expect(planGuide({ ...base, aim: { point: [0, 0, -9], usable: false, reason: 'far' } }).message).toBe(
      'plan.guide.far',
    );
  });

  it('guides through a column, corner by corner', () => {
    const columns = { ...base, phase: 'columns' as const, corners: 4 };
    expect(planGuide(columns)).toMatchObject({ message: 'plan.guide.columnStart', canTap: true });
    const ok = { ok: true as const, kind: 'corner' as const, column: { corners: [] } };
    expect(planGuide({ ...columns, column: { taps: 1, shape: ok, full: false } })).toMatchObject({
      message: 'plan.guide.columnMore',
      canTap: true,
    });
    expect(
      planGuide({ ...columns, column: { taps: 1, shape: { ok: false, reason: 'far' }, full: false } }),
    ).toMatchObject({ message: 'plan.guide.columnFar', canTap: true });
    expect(planGuide({ ...columns, column: { taps: 3, shape: ok, full: false } })).toMatchObject({
      message: 'plan.guide.columnDone',
      canTap: false,
    });
    expect(planGuide({ ...columns, column: { taps: 0, shape: null, full: true } }).canTap).toBe(false);
  });

  it('takes a ceiling height only when it is plausible', () => {
    const height = { ...base, phase: 'height' as const };
    expect(planGuide({ ...height, heightM: 2.45 })).toMatchObject({ message: 'plan.guide.height', canTap: true });
    expect(planGuide({ ...height, heightM: 1.1 })).toMatchObject({ message: 'plan.guide.ceilingEdge', canTap: false });
    expect(planGuide({ ...height, heightM: null })).toMatchObject({ message: 'plan.guide.noWall', canTap: false });
  });

  it('guides through a sloping ceiling, corner by corner', () => {
    const slope = { ...base, phase: 'height' as const, heightM: 2.45 };
    const top = (usable: boolean) => ({ aim: { heightM: 1.2, missM: usable ? 0.05 : 0.8, usable } });
    expect(planGuide({ ...slope, cornerTop: top(true) })).toMatchObject({
      message: 'plan.guide.slopeMark',
      canTap: true,
    });
    expect(planGuide({ ...slope, cornerTop: top(false) })).toMatchObject({
      message: 'plan.guide.slopeAim',
      canTap: false,
    });
    expect(planGuide({ ...slope, cornerTop: { aim: null } })).toMatchObject({ message: 'plan.guide.slopeAim' });
    // Flat: the wall's top edge, as before.
    expect(planGuide({ ...slope, cornerTop: null })).toMatchObject({ message: 'plan.guide.height' });
  });

  it('guides through a door or window', () => {
    const openings = { ...base, phase: 'openings' as const };
    expect(planGuide({ ...openings, opening: 'start' })).toMatchObject({
      message: 'plan.guide.openingStart',
      canTap: true,
    });
    expect(planGuide({ ...openings, opening: 'finish' })).toMatchObject({
      message: 'plan.guide.openingEnd',
      canTap: true,
    });
    expect(planGuide({ ...openings, opening: 'otherWall' })).toMatchObject({
      message: 'plan.guide.sameWall',
      canTap: false,
    });
    expect(planGuide({ ...openings, opening: 'tooSmall' }).canTap).toBe(false);
    expect(planGuide({ ...openings, opening: null }).message).toBe('plan.guide.noWall');
  });
});

describe('a corner hidden along its whole edge, from its two walls', () => {
  // The corner at (2, −1.5): the wall leading to it runs along z = −1.5 from x = −1, the next one
  // along x = 2 towards +z. The points are at their feet, a long way from the corner.
  const y = -0.2;
  const floor = (x: number, z: number): Vec3 => [x, y, z];

  it('is where the lines of the two walls meet', () => {
    const found = cornerFromWalls([floor(-1, -1.5), floor(0.4, -1.5)], [floor(2, 0.5), floor(2, 1.4)], y);
    expect(found.usable).toBe(true);
    expect(found.point![0]).toBeCloseTo(2);
    expect(found.point![1]).toBe(y);
    expect(found.point![2]).toBeCloseTo(-1.5);
  });

  it('works for walls that do not meet square, whatever order the points were taken in', () => {
    // The next wall leaves the corner at 60° instead of 90°.
    const dir: [number, number] = [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)];
    const along = (m: number) => floor(2 + dir[0] * m, -1.5 + dir[1] * m);
    const found = cornerFromWalls([floor(0.4, -1.5), floor(-1, -1.5)], [along(2), along(1)], y);
    expect(found.point![0]).toBeCloseTo(2);
    expect(found.point![2]).toBeCloseTo(-1.5);
  });

  it('asks for points further apart, another wall, or a nearer corner', () => {
    expect(cornerFromWalls([floor(0, -1.5), floor(0.1, -1.5)], [floor(2, 0.5), floor(2, 1.4)], y)).toMatchObject({
      usable: false,
      reason: 'short',
    });
    // Two points on the wall across the room: nearly parallel to the first wall.
    expect(cornerFromWalls([floor(-1, -1.5), floor(0.4, -1.5)], [floor(0, 2), floor(1, 2.2)], y)).toMatchObject({
      usable: false,
      reason: 'narrow',
    });
    // Points on a wall far across the room: the two lines meet over 6 m from them.
    const far = cornerFromWalls([floor(-1, -1.5), floor(0.4, -1.5)], [floor(0, 5), floor(0.6, 4)], y);
    expect(far).toMatchObject({ usable: false, reason: 'far' });
  });

  it('asks for one point on the wall leading to the corner after a corner, two otherwise, then two on the next', () => {
    expect(wallPickStep(true, 0)).toEqual({ wall: 'coming', again: false, last: false });
    expect(wallPickStep(true, 1)).toEqual({ wall: 'next', again: false, last: false });
    expect(wallPickStep(true, 2)).toEqual({ wall: 'next', again: true, last: true });
    expect(wallPickStep(false, 0)).toEqual({ wall: 'coming', again: false, last: false });
    expect(wallPickStep(false, 1)).toEqual({ wall: 'coming', again: true, last: false });
    expect(wallPickStep(false, 2)).toEqual({ wall: 'next', again: false, last: false });
    expect(wallPickStep(false, 3)).toEqual({ wall: 'next', again: true, last: true });
  });
});

describe('a corner hidden behind furniture', () => {
  const corner: Vec3 = [2, -0.2, -1.5];
  // Sights at the corner's vertical edge, above the furniture (1.6 m up), from two places.
  const edge: Vec3 = [2, 1.4, -1.5];

  it('is where two sights of its edge cross, seen from above', () => {
    const found = cornerFromSights(rayTo([0, 1.2, 0], edge), rayTo([1, 1.3, 0.5], edge), -0.2);
    expect(found.usable).toBe(true);
    expect(found.point![0]).toBeCloseTo(corner[0]);
    expect(found.point![1]).toBe(-0.2);
    expect(found.point![2]).toBeCloseTo(corner[2]);
  });

  it('does not care how high each aim was', () => {
    const found = cornerFromSights(rayTo([0, 1.2, 0], [2, 2.2, -1.5]), rayTo([1, 1.3, 0.5], [2, 0.9, -1.5]), 0);
    expect(found.point![0]).toBeCloseTo(2);
    expect(found.point![2]).toBeCloseTo(-1.5);
  });

  it('asks to step further aside when the two sights are nearly parallel', () => {
    expect(cornerFromSights(rayTo([0, 1.2, 0], edge), rayTo([0.1, 1.2, 0.05], edge), 0)).toMatchObject({
      usable: false,
      reason: 'narrow',
    });
  });

  it('tells two different edges apart: sights that cross behind the phone', () => {
    // The second sight points away from the first one's edge.
    expect(cornerFromSights(rayTo([0, 1.2, 0], edge), rayTo([1, 1.2, 0], [3, 1.2, 1]), 0)).toMatchObject({
      usable: false,
      reason: 'behind',
    });
  });

  it('refuses a crossing too far away to measure', () => {
    const far: Vec3 = [0, 1.4, -10];
    expect(cornerFromSights(rayTo([-2, 1.2, 0], far), rayTo([2, 1.2, 0], far), 0)).toMatchObject({
      usable: false,
      reason: 'far',
    });
  });
});

describe('realigning the outline', () => {
  const marked: Vec3[] = RECT.map(([x, z]) => [x, -0.2, z]);
  // The same room after the tracking lost itself: turned 30° and shifted, with another floor height.
  const turn = (30 * Math.PI) / 180;
  const moved = (p: Vec3): Vec3 => [
    p[0] * Math.cos(turn) - p[2] * Math.sin(turn) + 1.5,
    0.1,
    p[0] * Math.sin(turn) + p[2] * Math.cos(turn) - 0.7,
  ];

  it('moves every corner back onto the room from the last two aimed at again', () => {
    const move = realignment([marked[3], marked[2]], [moved(marked[3]), moved(marked[2])])!;
    expect(move).not.toBeNull();
    const back = realign(marked, move, 0.1);
    back.forEach((p, i) => {
      const want = moved(marked[i]);
      expect(p[0]).toBeCloseTo(want[0]);
      expect(p[1]).toBe(0.1);
      expect(p[2]).toBeCloseTo(want[2]);
    });
  });

  it('takes small aiming errors, never stretching the outline', () => {
    const aimed: [Vec3, Vec3] = [moved([-2.05, 0, 1.45]), moved([2.08, 0, 1.5])];
    const back = realign(marked, realignment([marked[3], marked[2]], aimed)!, 0);
    expect(Math.hypot(back[0][0] - back[1][0], back[0][2] - back[1][2])).toBeCloseTo(4);
  });

  it('refuses two aims not as far apart as the two corners', () => {
    expect(realignment([marked[3], marked[2]], [moved(marked[3]), moved([0.5, 0, 1.5])])).toBeNull();
    expect(realignment([marked[0], marked[0]], [moved(marked[0]), moved(marked[1])])).toBeNull();
  });
});

describe('watching the tracking', () => {
  it('tells a jump from a hand moving the phone', () => {
    const a = { place: place([0, 1.4, 0], 0), time: 1000 };
    expect(trackingJumped(a, { place: place([0.05, 1.4, 0], 10), time: 1033 })).toBe(false);
    expect(trackingJumped(a, { place: place([0.6, 1.4, 0.2], 0), time: 1033 })).toBe(true);
    // A long gap is a walk, not a jump.
    expect(trackingJumped(a, { place: place([0.6, 1.4, 0.2], 0), time: 3000 })).toBe(false);
  });
});

describe('what the screen says, beyond the steps', () => {
  const base: PlanGuideInput = {
    phase: 'corners',
    tracking: true,
    corners: 2,
    aim: { point: [0, 0, -1], usable: true },
    action: 'add',
    heightM: null,
    opening: null,
  };

  it('asks to turn more slowly, and takes no tap meanwhile', () => {
    expect(planGuide({ ...base, turnDps: PLAN.maxTurnDps + 5 })).toMatchObject({
      message: 'plan.guide.slower',
      canTap: false,
    });
    expect(planGuide({ ...base, turnDps: 20 }).canTap).toBe(true);
  });

  it('guides a hidden corner through its two sights', () => {
    expect(planGuide({ ...base, aim: null, action: null, sight: { step: 'first' } })).toMatchObject({
      message: 'plan.guide.sightFirst',
      canTap: true,
    });
    const crossing = { point: [1, 0, 1] as Vec3, usable: true as const };
    expect(planGuide({ ...base, aim: null, sight: { step: 'second', corner: crossing } })).toMatchObject({
      message: 'plan.guide.sightSecond',
      canTap: true,
    });
    const narrow = { point: null, usable: false as const, reason: 'narrow' as const };
    expect(planGuide({ ...base, sight: { step: 'second', corner: narrow } })).toMatchObject({
      message: 'plan.guide.sightWider',
      canTap: false,
    });
    const behind = { point: null, usable: false as const, reason: 'behind' as const };
    expect(planGuide({ ...base, sight: { step: 'second', corner: behind } }).message).toBe('plan.guide.sightSame');
    expect(
      planGuide({ ...base, corners: 3, action: 'close', sight: { step: 'second', corner: crossing } }),
    ).toMatchObject({
      closes: true,
    });
  });

  it('asks for the last corner, then the one before, to realign', () => {
    expect(planGuide({ ...base, phase: 'openings', realign: 0 })).toMatchObject({
      message: 'plan.guide.realignLast',
      canTap: true,
    });
    expect(planGuide({ ...base, realign: 1 }).message).toBe('plan.guide.realignBefore');
    expect(planGuide({ ...base, realign: 0, aim: { point: null, usable: false, reason: 'up' } })).toMatchObject({
      message: 'plan.guide.down',
      canTap: false,
    });
  });
});

describe('a sloping ceiling', () => {
  const floorY = -0.2;
  const corner: Vec3 = [2, floorY, -1.5];
  const eye: Vec3 = [0, floorY + 1.5, 0];

  it('is as high over a corner as where the aim passes its vertical edge', () => {
    const top = aimAtCornerTop(rayTo(eye, [2, floorY + 1.1, -1.5]), corner, floorY)!;
    expect(top.heightM).toBeCloseTo(1.1, 6);
    expect(top.missM).toBeCloseTo(0, 6);
    expect(top.usable).toBe(true);
    // A low knee wall under the roof is still a corner of the room.
    expect(aimAtCornerTop(rayTo(eye, [2, floorY + 0.6, -1.5]), corner, floorY)!.usable).toBe(true);
  });

  it('takes a small miss of the edge, not another corner', () => {
    const near = aimAtCornerTop(rayTo(eye, [2.1, floorY + 2.4, -1.5]), corner, floorY)!;
    expect(near.usable).toBe(true);
    expect(near.heightM).toBeGreaterThan(2.3);
    const other = aimAtCornerTop(rayTo(eye, [2, floorY + 2.4, 1.5]), corner, floorY)!;
    expect(other.usable).toBe(false);
    expect(other.missM).toBeGreaterThan(PLAN.cornerTopMissM);
  });

  it('refuses an aim away from the corner, straight up, or at the floor', () => {
    expect(aimAtCornerTop(rayTo(eye, [-2, floorY + 2, 1.5]), corner, floorY)).toBeNull();
    expect(aimAtCornerTop({ origin: eye, direction: [0, 1, 0] }, corner, floorY)).toBeNull();
    expect(aimAtCornerTop(rayTo(eye, [2, floorY + 0.1, -1.5]), corner, floorY)!.usable).toBe(false);
  });

  const heights = [2.6, 2.6, 1.2, 1.2];
  const plan = toPlan(takeCorners(RECT), 2.6, [], 5, heights);

  it('is kept with the plan, one height per corner, and read back', () => {
    expect(plan.cornerHeightsM).toEqual(heights);
    expect(parsePlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    expect(toPlan(takeCorners(RECT), 2.6, [], 5, [2.6, 1.2]).cornerHeightsM).toBeUndefined();
    expect(toPlan(takeCorners(RECT), 2.6, [], 5).cornerHeightsM).toBeUndefined();
  });

  it('leaves a plan flat when its heights are damaged or do not match its corners', () => {
    for (const bad of [[2.6, 2.6, 1.2], [2.6, 2.6, 1.2, -1], [2.6, 2.6, 1.2, 'x'], 'high']) {
      const read = parsePlan({ ...plan, cornerHeightsM: bad });
      expect(read).not.toBeNull();
      expect(read!.cornerHeightsM).toBeUndefined();
    }
  });

  it('keeps a translucent roof with the plan', () => {
    const patio = toPlan(takeCorners(RECT), 2.6, [], 5, heights, 'translucent');
    expect(parsePlan(JSON.parse(JSON.stringify(patio)))).toEqual(patio);
    expect(planFacts(patio).translucentRoof).toBe(true);
    expect(planFacts(plan).translucentRoof).toBe(false);
    expect(parsePlan({ ...patio, ceiling: 7 })).not.toHaveProperty('ceiling');
  });

  it('keeps its columns, seen from above, and gives their sides', () => {
    // In the room's first corner (-2, -1.5), where the plan starts.
    const column: Vec3[] = [
      [-2, -1.4, -1.5],
      [-1.6, -1.4, -1.5],
      [-1.6, -1.4, -1.2],
      [-2, -1.4, -1.2],
    ];
    const withColumn = toPlan(takeCorners(RECT), 2.6, [], 5, undefined, undefined, [column]);
    expect(withColumn.columns).toEqual([
      {
        corners: [
          [0, 0],
          [0.4, 0],
          [0.4, 0.3],
          [0, 0.3],
        ],
      },
    ]);
    expect(parsePlan(JSON.parse(JSON.stringify(withColumn)))).toEqual(withColumn);
    expect(planFacts(withColumn).columnsCm).toEqual([[40, 30]]);
    // The floor under the column is not the room's.
    expect(planFacts(withColumn).areaM2).toBe(12 - 0.12);
    expect(planFacts(plan).columnsCm).toEqual([]);
    expect(toPlan(takeCorners(RECT), 2.6, [], 5)).not.toHaveProperty('columns');
    expect(parsePlan({ ...withColumn, columns: [{ corners: [[0, 0]] }] })).not.toHaveProperty('columns');
  });

  it('gives its lowest and highest corner, and its height along a wall', () => {
    expect(planFacts(plan).heightRangeCm).toEqual([120, 260]);
    expect(planFacts(toPlan(takeCorners(RECT), 2.5)).heightRangeCm).toBeNull();
    // Wall 1 runs from a 2.6 m corner to a 1.2 m one, 3 m long.
    expect(heightAlongWall(plan, 1, 1.5)).toBeCloseTo(1.9, 6);
    expect(heightAlongWall(plan, 0, 2)).toBeCloseTo(2.6, 6);
    expect(heightAlongWall(toPlan(takeCorners(RECT), 2.5), 1, 1.5)).toBe(2.5);
  });
});

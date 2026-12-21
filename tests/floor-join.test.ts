import { describe, expect, it } from 'vitest';
import {
  doorsAgree,
  doorwaysOf,
  floorFacts,
  frameOf,
  joinFloor,
  overlapArea,
  placedCorners,
  placedPlan,
  placeByDoor,
  placementIn,
  outerThickness,
  outerWalls,
  startFloor,
  wallsBetween,
  type FloorSpace,
  type PlacedRoom,
} from '../src/floor-join';
import { parsePlan, toPlan, type FloorPlan, type Opening, type Vec2 } from '../src/floor-plan';
import type { Vec3 } from '../src/hull';
import { labelPoint, plansDxf, plansSvg, readableAngle } from '../src/plan-export';

/**
 * A made-up floor: a 4 × 3 m living room with a 3 × 3 m kitchen east of it, sharing the wall at
 * x = 4, traced in an AR session turned 25° and shifted from the floor's own axes. Each room is
 * traced from a different corner and the kitchen the other way round, as a user may.
 */

const TURN = (25 * Math.PI) / 180;
const FLOOR_Y = -1.3;
/** A floor point (x, y on the plan, meters) in the session's space. */
const session = ([x, y]: Vec2): Vec3 => [
  Math.cos(TURN) * x - Math.sin(TURN) * y + 3.1,
  FLOOR_Y,
  Math.sin(TURN) * x + Math.cos(TURN) * y - 0.7,
];
const LIVING: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
// Started at its far corner and traced clockwise seen from above.
const KITCHEN: Vec2[] = [
  [7, 3],
  [7, 0],
  [4, 0],
  [4, 3],
];

/** Plans of the two rooms as the floor walk saves them. */
function walk(id = 'walk-1', createdAt = 10) {
  const living = LIVING.map(session);
  const kitchen = KITCHEN.map(session);
  const floor = frameOf(living);
  const plan = (corners: Vec3[], at: number): FloorPlan => ({
    ...toPlan(corners, 2.5, [], at),
    placement: placementIn(floor, frameOf(corners), id),
  });
  return { living: plan(living, createdAt), kitchen: plan(kitchen, createdAt + 1) };
}

const near = (points: Vec2[], expected: Vec2[]) =>
  points.forEach((p, i) => {
    expect(p[0]).toBeCloseTo(expected[i][0], 3);
    expect(p[1]).toBeCloseTo(expected[i][1], 3);
  });

describe('placing the rooms of one walk on their floor', () => {
  it('puts every room where it is, in the first room’s frame', () => {
    const { living, kitchen } = walk();
    // The first room is the frame: it stays where its own plan has it.
    expect(living.placement).toMatchObject({ x: 0, y: 0, angle: 0 });
    near(placedCorners(living), LIVING);
    // The kitchen's own plan starts at its own first corner, but lands east of the living room.
    expect(kitchen.corners[0]).toEqual([0, 0]);
    near(placedCorners(kitchen), KITCHEN);
  });

  it('keeps the walls and openings of a placed plan, without its placement', () => {
    const { kitchen } = walk();
    const moved = placedPlan({
      ...kitchen,
      openings: [{ kind: 'door', wall: 2, fromM: 1, toM: 1.9, bottomM: 0, topM: 2 }],
    });
    expect(moved.placement).toBeUndefined();
    expect(moved.openings).toHaveLength(1);
    // Same wall lengths: a placement only turns and moves.
    const length = (p: Vec2[], k: number) => Math.hypot(p[(k + 1) % 4][0] - p[k][0], p[(k + 1) % 4][1] - p[k][1]);
    for (let k = 0; k < 4; k++) expect(length(moved.corners, k)).toBeCloseTo(length(kitchen.corners, k), 3);
  });

  it("moves a placed plan's columns with it", () => {
    const { kitchen } = walk();
    const column: Vec2[] = [
      [0, 0],
      [0.4, 0],
      [0.4, 0.4],
      [0, 0.4],
    ];
    const moved = placedPlan({ ...kitchen, columns: [{ corners: column }] });
    // The column stays in the kitchen's first corner, wherever the kitchen lands.
    expect(moved.columns![0].corners[0][0]).toBeCloseTo(moved.corners[0][0], 3);
    expect(moved.columns![0].corners[0][1]).toBeCloseTo(moved.corners[0][1], 3);
    expect(placedPlan(kitchen)).not.toHaveProperty('columns');
  });

  it('leaves a plan drawn on its own where it was drawn', () => {
    const alone = toPlan(LIVING.map(session), 2.5, [], 1);
    expect(placedCorners(alone)).toEqual(alone.corners);
  });

  it('is kept with the plan and read back; a damaged one reads as drawn on its own', () => {
    const { kitchen } = walk();
    expect(parsePlan(JSON.parse(JSON.stringify(kitchen)))).toEqual(kitchen);
    for (const placement of [{ ...kitchen.placement, walk: '' }, { ...kitchen.placement, x: 'far' }, 'here', null]) {
      const read = parsePlan({ ...kitchen, placement });
      expect(read).not.toBeNull();
      expect(read!.placement).toBeUndefined();
    }
  });
});

/** A made-up door 80 cm wide, 1 to 1.8 m along a wall. */
const door = (wall: number, fromM = 1, toM = 1.8): Opening => ({ kind: 'door', wall, fromM, toM, bottomM: 0, topM: 2 });

/** Another day's AR session: turned 110° and shifted, nothing like the walk's. */
const otherDay = ([x, y]: Vec2): Vec3 => {
  const turn = (110 * Math.PI) / 180;
  return [Math.cos(turn) * x - Math.sin(turn) * y - 5, 0.2, Math.sin(turn) * x + Math.cos(turn) * y + 8];
};

describe('placing a room traced on its own by a door it shares', () => {
  // The living room's wall 1 runs up x = 4 from y = 0; its door is at y = 1–1.8. The kitchen,
  // traced alone another day from its corner (7, 3), has the same wall as its wall 2, from y = 0.
  const living = { id: 'l', plan: placedPlan({ ...walk().living, openings: [door(1)] }) };
  const kitchen = toPlan(
    KITCHEN.map(otherDay),
    2.5,
    [{ kind: 'window', wall: 0, fromM: 1, toM: 2, bottomM: 1, topM: 2 }, door(2)],
    20,
  );

  it('lists the doors and arches of a plan, not its windows', () => {
    const doorways = doorwaysOf(kitchen);
    expect(doorways).toHaveLength(1);
    expect(doorways[0]).toMatchObject({ index: 1, kind: 'door', wall: 2 });
    expect(doorways[0].widthM).toBeCloseTo(0.8, 6);
  });

  it('turns and moves the room so the two doors meet, on either side of the wall', () => {
    const placement = placeByDoor(living, 0, kitchen, 1, 'walk-1');
    expect(placement).toMatchObject({ walk: 'walk-1', byDoor: { room: 'l' } });
    near(placedCorners({ ...kitchen, placement: placement! }), KITCHEN);
  });

  it('leaves the wall’s taped thickness between the two rooms', () => {
    const placement = placeByDoor(living, 0, kitchen, 1, 'walk-1', 0.15);
    expect(placement!.byDoor).toEqual({ room: 'l', thicknessM: 0.15 });
    near(
      placedCorners({ ...kitchen, placement: placement! }),
      KITCHEN.map(([x, y]): Vec2 => [x + 0.15, y]),
    );
  });

  it('matches doors off-centre on their walls, and refuses an opening that is no doorway', () => {
    // The same door seen from the kitchen is 1–1.8 m up from y = 0 whichever way its wall runs:
    // traced the other way round, the kitchen's wall would run down, and its door is then 1.2–2 m.
    const reversed = toPlan([...KITCHEN].reverse().map(otherDay), 2.5, [door(0, 1.2, 2)], 20);
    const placement = placeByDoor(living, 0, reversed, 0, 'walk-1');
    near(placedCorners({ ...reversed, placement: placement! }), [...KITCHEN].reverse());
    expect(placeByDoor(living, 0, kitchen, 0, 'walk-1')).toBeNull();
    expect(placeByDoor(living, 3, kitchen, 1, 'walk-1')).toBeNull();
  });

  it('warns when the two doors are not about as wide', () => {
    const [here] = doorwaysOf(kitchen);
    expect(doorsAgree(here, { ...here, widthM: 0.88 })).toBe(true);
    expect(doorsAgree(here, { ...here, widthM: 0.95 })).toBe(false);
  });

  it('starts a floor from a room traced on its own, and joins the rooms placed from it', () => {
    const alone = toPlan(LIVING.map(otherDay), 2.5, [door(1)], 5);
    const first = { ...alone, placement: startFloor('floor-a') };
    const placed = { id: 'l', plan: placedPlan(first) };
    near(placed.plan.corners, LIVING);
    const second = { ...kitchen, placement: placeByDoor(placed, 0, kitchen, 1, 'floor-a', 0.1)! };
    const joined = joinFloor([
      { id: 'l', name: 'Living room', plan: first },
      { id: 'k', name: 'Kitchen', plan: second },
    ]);
    expect(joined.walk).toBe('floor-a');
    expect(joined.rooms.map((r) => r.byDoor)).toEqual([undefined, { room: 'l', thicknessM: 0.1 }]);
    expect(joined.rooms.map((r) => r.start)).toEqual([true, undefined]);
    expect(parsePlan(JSON.parse(JSON.stringify(first)))!.placement).toEqual(first.placement);
    expect(floorFacts(joined.rooms).overlapping).toEqual([]);
  });

  it('keeps how a room was placed, and reads a damaged record as no record', () => {
    const plan = { ...kitchen, placement: placeByDoor(living, 0, kitchen, 1, 'walk-1', 0.15)! };
    expect(parsePlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    const thick = { ...plan, placement: { ...plan.placement, byDoor: { room: 'l', thicknessM: 3 } } };
    expect(parsePlan(thick)!.placement!.byDoor).toEqual({ room: 'l' });
    const broken = { ...plan, placement: { ...plan.placement, byDoor: { room: '' } } };
    expect(parsePlan(broken)!.placement).toEqual({ ...plan.placement, byDoor: undefined });
  });
});

describe('the outer walls of a floor', () => {
  /** The living room (4 × 3 m at the origin) and the kitchen east of it, `gap` meters of wall between. */
  const rooms = (gap: number, livingOpenings: Opening[] = []): PlacedRoom[] => {
    const { living, kitchen } = walk();
    const moved = placedPlan(kitchen);
    return [
      { id: 'l', name: 'Living room', plan: placedPlan({ ...living, openings: livingOpenings }) },
      { id: 'k', name: 'Kitchen', plan: { ...moved, corners: moved.corners.map(([x, y]): Vec2 => [x + gap, y]) } },
    ];
  };
  const inPoly = (p: Vec2, poly: readonly Vec2[]) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  const solidAt = (pieces: Vec2[][], p: Vec2) => pieces.some((q) => inPoly(p, q));

  it('fills the walls that face outside, round the corners and across the wall between the rooms', () => {
    const outer = outerWalls(rooms(0.12), 0.25);
    expect(outer.thicknessM).toBe(0.25);
    // 4 + 3 + 4 m of the living room, 3 + 3 + 3 m of the kitchen: not the wall they share.
    expect(outer.lengthM).toBeCloseTo(20, 1);
    // Sample the plan every 5 cm: solid exactly in the 25 cm ring round the two rooms and the wall between.
    const box = { x0: -0.25, x1: 7.37, y0: -0.25, y1: 3.25 };
    const wrong: Vec2[] = [];
    for (let x = -0.6; x <= 7.7; x += 0.05) {
      for (let y = -0.6; y <= 3.6; y += 0.05) {
        const inRing = x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1 && !(x > 0 && x < 7.12 && y > 0 && y < 3);
        // Stay clear of the edges, where rounding decides.
        const edge =
          [box.x0, box.x1, 0, 7.12].some((e) => Math.abs(x - e) < 0.02) ||
          [box.y0, box.y1, 0, 3].some((e) => Math.abs(y - e) < 0.02);
        if (!edge && solidAt(outer.pieces, [x, y]) !== inRing) wrong.push([x, y]);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('leaves a window in an outer wall open', () => {
    // The living room's first wall runs along y = 0 from x = 0 to 4.
    const window: Opening = { kind: 'window', wall: 0, fromM: 1, toM: 2, bottomM: 0.9, topM: 2 };
    const outer = outerWalls(rooms(0.12, [window]), 0.25);
    expect(solidAt(outer.pieces, [1.5, -0.1])).toBe(false);
    expect(solidAt(outer.pieces, [0.5, -0.1])).toBe(true);
    expect(solidAt(outer.pieces, [2.5, -0.1])).toBe(true);
  });

  it('runs a single room’s outer wall all round it', () => {
    const [living] = rooms(0);
    const outer = outerWalls([living], 0.2);
    expect(outer.lengthM).toBeCloseTo(14, 1);
    expect(solidAt(outer.pieces, [-0.1, -0.1])).toBe(true);
    expect(solidAt(outer.pieces, [4.1, 3.1])).toBe(true);
    expect(solidAt(outer.pieces, [2, 1.5])).toBe(false);
  });

  it('reads a floor’s taped thickness, and nothing else', () => {
    expect(outerThickness({ 'Planta 1': 0.25 }, ' Planta 1 ')).toBe(0.25);
    expect(outerThickness({ 'Planta 1': 0.25 }, 'Planta 2')).toBeNull();
    expect(outerThickness({ 'Planta 1': 2 }, 'Planta 1')).toBeNull();
    expect(outerThickness(undefined, 'Planta 1')).toBeNull();
  });
});

describe('walls between the rooms of a floor', () => {
  /** The walked rooms with the kitchen moved east by `gap` meters, and a door in each face of the wall. */
  const rooms = (gap: number): PlacedRoom[] => {
    const { living, kitchen } = walk();
    const moved = placedPlan({ ...kitchen, openings: [door(2)] });
    return [
      { id: 'l', name: 'Living room', plan: placedPlan({ ...living, openings: [door(1)] }) },
      { id: 'k', name: 'Kitchen', plan: { ...moved, corners: moved.corners.map(([x, y]): Vec2 => [x + gap, y]) } },
    ];
  };

  it('finds the wall two rooms share and its thickness, with their door left open', () => {
    const [wall] = wallsBetween(rooms(0.12));
    expect(wall).toMatchObject({
      rooms: ['l', 'k'],
      names: ['Living room', 'Kitchen'],
      thicknessM: 0.12,
      taped: false,
    });
    // The living room's wall runs up x = 4 from y = 0; the door is at y = 1–1.8.
    expect(wall.pieces).toHaveLength(2);
    near(wall.pieces[0], [
      [4, 0],
      [4, 1],
      [4.12, 1],
      [4.12, 0],
    ]);
    near(wall.pieces[1], [
      [4, 1.8],
      [4, 3],
      [4.12, 3],
      [4.12, 1.8],
    ]);
  });

  it('sees no wall where rooms touch, are too far apart, or only meet at a corner', () => {
    expect(wallsBetween(rooms(0))).toEqual([]);
    expect(wallsBetween(rooms(0.9))).toEqual([]);
    const [living, kitchen] = rooms(0.12);
    const corner = {
      ...kitchen,
      plan: { ...kitchen.plan, corners: kitchen.plan.corners.map(([x, y]): Vec2 => [x, y + 2.9]) },
    };
    expect(wallsBetween([living, corner])).toEqual([]);
  });

  it('takes a thickness taped at the door, and only for that wall', () => {
    const [living, kitchen] = rooms(0.15);
    const placed = { ...kitchen, byDoor: { room: 'l', thicknessM: 0.15 } };
    expect(wallsBetween([living, placed])[0]).toMatchObject({ thicknessM: 0.15, taped: true });
    const [, apart] = rooms(0.3);
    expect(wallsBetween([living, { ...apart, byDoor: { room: 'l', thicknessM: 0.15 } }])[0]).toMatchObject({
      thicknessM: 0.3,
      taped: false,
    });
  });

  it('draws the wall between rooms solid in the SVG and the DXF', () => {
    const placed = rooms(0.12);
    const solid = wallsBetween(placed).flatMap((w) => w.pieces);
    const parts = placed.map((r) => ({ plan: r.plan, label: r.name }));
    const svg = plansSvg(parts, { unit: 'cm', solid });
    expect(svg).toContain(
      '<g fill="#1d2430" stroke="#1d2430" stroke-width="0.6" stroke-linejoin="round"><polygon points="400 0 400 100 412 100 412 0"/>',
    );
    expect(plansSvg(parts, { unit: 'cm' })).not.toContain('stroke-linejoin="round"');
    const dxf = plansDxf(parts, solid);
    expect(dxf.match(/\r\nSOLID\r\n/g)).toHaveLength(2);
    // Corners 1, 2, 4, 3: (4, 0), (4, −1), (4.12, 0), (4.12, −1) with DXF's y up.
    expect(dxf).toContain(
      ' 10\r\n4\r\n 20\r\n0\r\n 30\r\n0\r\n 11\r\n4\r\n 21\r\n-1\r\n 31\r\n0\r\n 12\r\n4.12\r\n 22\r\n0\r\n',
    );
  });

  it('follows a wall that is not square to the floor’s axes', () => {
    const turn =
      (deg: number) =>
      (p: Vec2): Vec2 => {
        const a = (deg * Math.PI) / 180;
        return [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a)];
      };
    const turned = rooms(0.2).map((r) => ({ ...r, plan: { ...r.plan, corners: r.plan.corners.map(turn(30)) } }));
    const [wall] = wallsBetween(turned);
    expect(wall.thicknessM).toBeCloseTo(0.2, 3);
    expect(wall.pieces).toHaveLength(2);
  });
});

describe('the plan of a floor', () => {
  const { living, kitchen } = walk('walk-1', 10);
  const spaces: FloorSpace[] = [
    { id: 'k', name: 'Kitchen', plan: kitchen },
    { id: 'l', name: 'Living room', plan: living },
    { id: 'b', name: 'Bathroom' },
    { id: 'h', name: 'Hall', plan: toPlan(LIVING.map(session), 2.5, [], 99) },
  ];

  it('draws the rooms of the walk in the order they were traced, and lists the others', () => {
    const joined = joinFloor(spaces);
    expect(joined.walk).toBe('walk-1');
    expect(joined.rooms.map((r) => r.name)).toEqual(['Living room', 'Kitchen']);
    near(joined.rooms[1].plan.corners, KITCHEN);
    expect(joined.left).toEqual([
      { id: 'b', name: 'Bathroom', hasPlan: false },
      { id: 'h', name: 'Hall', hasPlan: true },
    ]);
  });

  it('takes the walk with the most rooms, then the latest; never mixes two walks', () => {
    const later = walk('walk-2', 50);
    const joined = joinFloor([...spaces, { id: 'x', name: 'Study', plan: later.living }]);
    expect(joined.walk).toBe('walk-1');
    expect(joined.left.map((s) => s.id)).toContain('x');
    const tie = joinFloor([
      { id: 'a', name: 'A', plan: living },
      { id: 'c', name: 'C', plan: later.kitchen },
    ]);
    expect(tie.walk).toBe('walk-2');
    expect(joinFloor([{ id: 'b', name: 'Bathroom' }])).toEqual({
      walk: null,
      rooms: [],
      left: [{ id: 'b', name: 'Bathroom', hasPlan: false }],
    });
  });

  it('adds up the rooms and gives the floor’s outer size', () => {
    const facts = floorFacts(joinFloor(spaces).rooms);
    expect(facts).toMatchObject({ rooms: 2, areaM2: 21, lengthCm: 700, widthCm: 300, overlapping: [] });
  });

  it('tells two rooms that overlap: the tracking drifted between them', () => {
    const shifted: FloorPlan = { ...kitchen, placement: { ...kitchen.placement!, x: kitchen.placement!.x - 1 } };
    const facts = floorFacts(
      joinFloor([
        { id: 'l', name: 'Living room', plan: living },
        { id: 'k', name: 'Kitchen', plan: shifted },
      ]).rooms,
    );
    expect(facts.overlapping).toEqual([['Living room', 'Kitchen']]);
    // Sharing a wall is no overlap; a 1 m wide strip of a 3 m deep room is 3 m².
    expect(overlapArea(LIVING, KITCHEN)).toBe(0);
    expect(
      overlapArea(
        LIVING,
        KITCHEN.map(([x, y]): Vec2 => [x - 1, y]),
      ),
    ).toBeCloseTo(3, 1);
  });

  it('draws the floor in one SVG and one DXF, each room named, lengths inside each room', () => {
    const parts = joinFloor(spaces).rooms.map((r) => ({ plan: r.plan, label: r.name }));
    const svg = plansSvg(parts, { unit: 'cm' });
    expect(svg.match(/<polygon /g)).toHaveLength(2);
    expect(svg).toContain('>Living room</text>');
    expect(svg).toContain('>Kitchen</text>');
    // The shared wall is written twice, once inside each room, not on top of each other, and
    // turned along the wall.
    const shared = [...svg.matchAll(/<text x="([\d.-]+)" y="150" transform="rotate\(-90 /g)].map((m) => Number(m[1]));
    expect(shared.some((x) => x < 400)).toBe(true);
    expect(shared.some((x) => x > 400)).toBe(true);
    const dxf = plansDxf(parts);
    expect(dxf).toContain('ROOMS');
    expect(dxf).toContain('\r\nKitchen\r\n');
    // Lengths on a floor are turned along their walls in the DXF too (group 50).
    expect(dxf).toMatch(/\r\n 50\r\n90\r\n/);
  });

  it('leaves out a length that would not fit beside its wall on a floor', () => {
    const tiny = {
      plan: {
        ...walk().kitchen,
        corners: [
          [7, 0],
          [7.3, 0],
          [7.3, 0.3],
          [7, 0.3],
        ] as Vec2[],
      },
    };
    const svg = plansSvg([{ plan: walk().living }, tiny], { unit: 'cm' });
    expect(svg).toContain('>400 cm</text>');
    expect(svg).not.toContain('>30 cm</text>');
  });

  it('lays text along a wall, never upside down', () => {
    expect(readableAngle([0, 0], [1, 0])).toBe(0);
    expect(readableAngle([1, 0], [0, 0])).toBe(0);
    expect(readableAngle([0, 0], [0, 1])).toBe(-90);
    expect(readableAngle([0, 1], [0, 0])).toBe(-90);
    expect(readableAngle([0, 0], [1, 1])).toBe(45);
    expect(readableAngle([1, 1], [0, 0])).toBe(45);
    expect(readableAngle([0, 1], [1, 0])).toBe(-45);
  });

  it('writes a room’s name inside it, even in an L', () => {
    expect(labelPoint(LIVING)).toEqual([2, 1.5]);
    const L: Vec2[] = [
      [0, 0],
      [5, 0],
      [5, 1],
      [1, 1],
      [1, 5],
      [0, 5],
    ];
    const [x, y] = labelPoint(L);
    expect((x <= 5 && y <= 1) || (x <= 1 && y <= 5)).toBe(true);
  });
});

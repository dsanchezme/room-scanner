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
  startFloor,
  type FloorSpace,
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

import { describe, expect, it } from 'vitest';
import { projectPoint, type ArPlace } from '../src/ar';
import type { Vec2 } from '../src/floor-plan';
import type { Vec3 } from '../src/hull';
import { findEdge, toGrey } from '../src/image-edges';
import {
  addEdge,
  ceilingHeight,
  edgeNext,
  emptyRoom,
  placeEdge,
  roomOutline,
  type EdgeRoom,
  type PlacedEdge,
} from '../src/room-edges';
import { makeScene, OFFSET, PHOTO_H, PHOTO_W, placeAt, render, ROOM, toSession } from './synthetic-room';

const FLOOR_Y = OFFSET[1];
const EYE: Vec3 = [ROOM.length / 2, 1.4, ROOM.width / 2];
const plan = (p: Vec3): Vec2 => {
  const s = toSession(p);
  return [s[0], s[2]];
};
const CORNERS: Vec2[] = [
  plan([0, 0, 0]),
  plan([ROOM.length, 0, 0]),
  plan([ROOM.length, 0, ROOM.width]),
  plan([0, 0, ROOM.width]),
];

/** The camera at `eye` (room coordinates) looking at a point of the room. */
function lookingAt(target: Vec3, eye: Vec3 = EYE): ArPlace {
  const d = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
  const yaw = (Math.atan2(d[0], -d[2]) * 180) / Math.PI;
  const pitch = (Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180) / Math.PI;
  return placeAt(eye, yaw, pitch);
}

/** A segment of the room (room coordinates) as an edge of the picture. */
function edgeOf(place: ArPlace, a: Vec3, b: Vec3) {
  const pa = projectPoint(place, toSession(a))!;
  const pb = projectPoint(place, toSession(b))!;
  return { a: [pa.x, pa.y] as [number, number], b: [pb.x, pb.y] as [number, number] };
}

/** Aims at a segment of the room and adds what it is. */
function aim(room: EdgeRoom, a: Vec3, b: Vec3, eye: Vec3 = EYE): { room: EdgeRoom; placed: PlacedEdge } {
  const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const place = lookingAt(mid, eye);
  const placed = placeEdge(place, edgeOf(place, a, b), FLOOR_Y, room);
  return { room: addEdge(room, placed, [place.view[12], place.view[14]]), placed };
}

const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const { length: L, width: W, height: H } = ROOM;

/** The four walls' feet, a meter of each round its middle. */
const FEET: [Vec3, Vec3][] = [
  [
    [L / 2 - 0.5, 0, 0],
    [L / 2 + 0.5, 0, 0],
  ],
  [
    [L, 0, W / 2 - 0.5],
    [L, 0, W / 2 + 0.5],
  ],
  [
    [L / 2 + 0.5, 0, W],
    [L / 2 - 0.5, 0, W],
  ],
  [
    [0, 0, W / 2 + 0.5],
    [0, 0, W / 2 - 0.5],
  ],
];

describe('placeEdge', () => {
  it('takes a wall foot to the floor, in meters', () => {
    const { placed } = aim(emptyRoom(), ...FEET[0]);
    expect(placed.kind).toBe('floor');
    if (placed.kind !== 'floor') return;
    expect(near(placed.a, plan(FEET[0][0]))).toBeLessThan(0.01);
    expect(near(placed.b, plan(FEET[0][1]))).toBeLessThan(0.01);
  });

  it("takes a skirting's top to the wall's face with the skirting's height, and too far without it", () => {
    const top: [Vec3, Vec3] = [
      [L / 2 - 0.5, 0.1, 0],
      [L / 2 + 0.5, 0.1, 0],
    ];
    const place = lookingAt([L / 2, 0.1, 0]);
    const edge = edgeOf(place, ...top);
    const placed = placeEdge(place, edge, FLOOR_Y, emptyRoom(), 0.1);
    expect(placed.kind).toBe('floor');
    if (placed.kind !== 'floor') return;
    expect(near(placed.a, plan(FEET[0][0]))).toBeLessThan(0.01);
    expect(near(placed.b, plan(FEET[0][1]))).toBeLessThan(0.01);
    // Taken for the floor's own edge, the wall comes out about 10 cm beyond.
    const wrong = placeEdge(place, edge, FLOOR_Y, emptyRoom());
    if (wrong.kind !== 'floor') throw new Error('expected a floor edge');
    expect(near(wrong.a, plan(FEET[0][0]))).toBeGreaterThan(0.08);
  });

  it('takes two walls meeting as upright, pointing at the corner', () => {
    const { placed } = aim(emptyRoom(), [0, 0.6, 0], [0, 1.8, 0]);
    expect(placed.kind).toBe('upright');
    if (placed.kind !== 'upright') return;
    const corner = CORNERS[0];
    const d = [corner[0] - placed.from[0], corner[1] - placed.from[1]];
    expect(Math.abs(d[0] * placed.dir[1] - d[1] * placed.dir[0])).toBeLessThan(0.01);
  });

  it('asks for the wall before a ceiling edge can give the height', () => {
    expect(aim(emptyRoom(), [L / 2 - 0.5, H, 0], [L / 2 + 0.5, H, 0]).placed).toEqual({
      kind: 'none',
      reason: 'noWall',
    });
  });

  it('gives the ceiling height from a ceiling edge of a wall found', () => {
    const room = aim(emptyRoom(), ...FEET[0]).room;
    const { placed } = aim(room, [L / 2 - 0.5, H, 0], [L / 2 + 0.5, H, 0]);
    expect(placed.kind).toBe('ceilingHeight');
    if (placed.kind === 'ceilingHeight') expect(placed.heightM).toBeCloseTo(H, 2);
  });

  it('turns down an edge that runs from below the eyes to above them', () => {
    expect(aim(emptyRoom(), [L / 2 - 0.5, 0, 0], [L / 2 + 0.5, 2, 0]).placed).toEqual({
      kind: 'none',
      reason: 'oblique',
    });
  });
});

describe('a room from its edges', () => {
  it('counts what is missing as walls are aimed at, then the height', () => {
    let room = emptyRoom();
    expect(roomOutline(room)).toMatchObject({ corners: null, missingWalls: 4, aimsLeft: 5 });
    const missing: number[] = [];
    for (const foot of FEET) {
      room = aim(room, ...foot).room;
      missing.push(roomOutline(room).missingWalls);
    }
    expect(missing).toEqual([3, 2, 1, 0]);
    const outline = roomOutline(room);
    expect(outline.corners).toHaveLength(4);
    for (const corner of CORNERS) {
      expect(Math.min(...outline.corners!.map((c) => near(c.at, corner)))).toBeLessThan(0.02);
    }
    expect(outline.aimsLeft).toBe(1);
    expect(edgeNext(true, outline)).toBe('height');
    room = aim(room, [L / 2 - 0.5, H, W], [L / 2 + 0.5, H, W]).room;
    expect(ceilingHeight(room)).toBeCloseTo(H, 2);
    expect(roomOutline(room).aimsLeft).toBe(0);
    expect(edgeNext(true, roomOutline(room))).toBe('check');
  });

  it('counts two walls facing each other as two missing', () => {
    let room = aim(emptyRoom(), ...FEET[0]).room;
    room = aim(room, ...FEET[2]).room;
    expect(roomOutline(room).missingWalls).toBe(2);
  });

  it('joins two aims at one wall into one wall', () => {
    let room = aim(emptyRoom(), ...FEET[0]).room;
    room = aim(room, [0.3, 0, 0], [1.2, 0, 0]).room;
    expect(room.walls).toHaveLength(1);
    expect(room.walls[0].ends).toHaveLength(4);
  });

  it('finds a wall hidden down low from its top, once the height is known', () => {
    // The wall at x = length is behind a sofa: its foot is never seen.
    let room = emptyRoom();
    for (const foot of [FEET[0], FEET[2], FEET[3]]) room = aim(room, ...foot).room;
    room = aim(room, [L / 2 - 0.5, H, 0], [L / 2 + 0.5, H, 0]).room;
    const top = aim(room, [L, H, W / 2 - 0.5], [L, H, W / 2 + 0.5]);
    expect(top.placed.kind).toBe('ceiling');
    const outline = roomOutline(top.room);
    expect(outline.corners).toHaveLength(4);
    for (const corner of CORNERS) {
      expect(Math.min(...outline.corners!.map((c) => near(c.at, corner)))).toBeLessThan(0.03);
    }
    expect(top.room.walls.find((w) => w.fromCeiling)).toBeDefined();
  });

  it('computes a corner hidden behind a wardrobe and marks the ones an upright edge saw', () => {
    let room = emptyRoom();
    for (const foot of FEET) room = aim(room, ...foot).room;
    room = aim(room, [0, 0.6, 0], [0, 1.8, 0]).room;
    const corners = roomOutline(room).corners!;
    const seen = corners.filter((c) => c.seen);
    expect(seen).toHaveLength(1);
    expect(near(seen[0].at, CORNERS[0])).toBeLessThan(0.02);
    // The other three were computed, never aimed at.
    expect(corners.filter((c) => !c.seen)).toHaveLength(3);
  });

  it('asks for the floor first and is done when every corner was seen', () => {
    let room = emptyRoom();
    expect(edgeNext(false, roomOutline(room))).toBe('floor');
    expect(edgeNext(true, roomOutline(room))).toBe('wall');
    for (const foot of FEET) room = aim(room, ...foot).room;
    room = aim(room, [L / 2 - 0.5, H, 0], [L / 2 + 0.5, H, 0]).room;
    for (const [x, z] of [
      [0, 0],
      [L, 0],
      [L, W],
      [0, W],
    ]) {
      room = aim(room, [x, 0.6, z], [x, 1.8, z]).room;
    }
    expect(edgeNext(true, roomOutline(room))).toBe('done');
  });
});

describe('edges found in a rendered photo', () => {
  it('finds a plain wall foot in the picture and puts it within 3 cm', () => {
    const scene = makeScene({ wallContrast: 3 });
    const target: Vec3 = [L / 2, 0, 0];
    const place = lookingAt([L / 2, 0.5, 0]);
    const at = projectPoint(place, toSession(target))!;
    const edge = findEdge(toGrey(render(scene, place), PHOTO_W, PHOTO_H), [at.x, at.y]);
    expect(edge).not.toBeNull();
    const placed = placeEdge(place, edge!, FLOOR_Y, emptyRoom());
    expect(placed.kind).toBe('floor');
    if (placed.kind !== 'floor') return;
    // Both ends on the wall's foot (z = 0 in the room).
    const wall = addEdge(emptyRoom(), placed, [place.view[12], place.view[14]]).walls[0].line;
    const foot = plan(target);
    const offset = (foot[0] - wall.at[0]) * wall.normal[0] + (foot[1] - wall.at[1]) * wall.normal[1];
    expect(Math.abs(offset)).toBeLessThan(0.03);
  });

  it('finds the upright edge of a corner in the picture', () => {
    const scene = makeScene({ wallContrast: 3 });
    // Two walls of slightly different shade, as two walls catch the light differently.
    const place = lookingAt([0, 1.2, W]);
    const at = projectPoint(place, toSession([0, 1.2, W]))!;
    const edge = findEdge(toGrey(render(scene, place), PHOTO_W, PHOTO_H), [at.x, at.y]);
    expect(edge).not.toBeNull();
    expect(placeEdge(place, edge!, FLOOR_Y, emptyRoom()).kind).toBe('upright');
  });
});

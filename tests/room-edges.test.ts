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
  squaredLines,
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

  it('takes the height only where the ceiling edge meets the wall near its marks', () => {
    // The wall's mark covers 1.6–2.6 m along it; this ceiling edge is over 1.1 m away from it.
    const room = aim(emptyRoom(), ...FEET[0]).room;
    expect(aim(room, [0.05, H, 0], [0.45, H, 0]).placed).toEqual({ kind: 'none', reason: 'farFromMark' });
    // Within a meter of the mark it gives the height.
    expect(aim(room, [0.8, H, 0], [1.3, H, 0]).placed.kind).toBe('ceilingHeight');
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

  it('asks for another mark on a wall marked over too short a stretch before closing', () => {
    let room = aim(emptyRoom(), [L / 2 - 0.15, 0, 0], [L / 2 + 0.2, 0, 0]).room;
    for (const foot of FEET.slice(1)) room = aim(room, ...foot).room;
    let outline = roomOutline(room);
    expect(outline.missingWalls).toBe(0);
    expect(outline.corners).toBeNull();
    expect(outline.shortWalls).toEqual([{ wall: 0, spanM: expect.closeTo(0.35, 2), neededM: 1 }]);
    expect(outline.aimsLeft).toBe(2);
    expect(edgeNext(true, outline)).toBe('span');
    // A mark near the wall's other end makes the stretch long enough.
    room = aim(room, [0.4, 0, 0], [0.8, 0, 0]).room;
    outline = roomOutline(room);
    expect(outline.shortWalls).toEqual([]);
    expect(outline.corners).toHaveLength(4);
  });

  it('asks a short wall for a third of its length only', () => {
    // A 4 × 1.2 m room: on its 1.2 m wall, 0.42 m of marks is enough and 0.3 m is not.
    const box = (piece: number) => {
      const pieces: [Vec2, Vec2][] = [
        [
          [0, 0],
          [4, 0],
        ],
        [
          [4, 0.6 - piece / 2],
          [4, 0.6 + piece / 2],
        ],
        [
          [4, 1.2],
          [0, 1.2],
        ],
        [
          [0, 1.2],
          [0, 0],
        ],
      ];
      let room = emptyRoom();
      for (const [a, b] of pieces) room = addEdge(room, { kind: 'floor', a, b }, [2, 0.6]);
      return roomOutline(room);
    };
    expect(box(0.42).shortWalls).toEqual([]);
    expect(box(0.3).shortWalls).toEqual([{ wall: 1, spanM: expect.closeTo(0.3, 6), neededM: expect.closeTo(0.4, 6) }]);
  });

  it('squares walls that are nearly square and leaves a slanted one as it is', () => {
    // A 4 × 3 m room aimed at with one wall 3° off, and a fifth wall cutting a corner at 45°.
    const turn = (p: Vec2, deg: number, about: Vec2): Vec2 => {
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const d = [p[0] - about[0], p[1] - about[1]];
      return [about[0] + c * d[0] - s * d[1], about[1] + s * d[0] + c * d[1]];
    };
    const pieces: [Vec2, Vec2][] = [
      [
        [0.5, 0],
        [3, 0],
      ],
      [turn([4, 0.8], 3, [4, 1.5]), turn([4, 2.2], 3, [4, 1.5])],
      [
        [3, 3],
        [1.5, 3],
      ],
      [
        [0, 2.5],
        [0, 0.5],
      ],
      [
        [0.1, 2.4],
        [0.6, 2.9],
      ],
    ];
    let room = emptyRoom();
    for (const [a, b] of pieces) room = addEdge(room, { kind: 'floor', a, b }, [2, 1.5]);
    const lines = squaredLines(room.walls);
    const cross = (i: number, j: number) =>
      lines[i].normal[0] * lines[j].normal[1] - lines[i].normal[1] * lines[j].normal[0];
    const dot = (i: number, j: number) =>
      lines[i].normal[0] * lines[j].normal[0] + lines[i].normal[1] * lines[j].normal[1];
    // The four main walls are square with each other, each turned about the middle of its piece.
    for (const [i, j] of [
      [0, 1],
      [1, 2],
      [2, 3],
    ])
      expect(Math.abs(dot(i, j))).toBeLessThan(1e-9);
    expect(Math.abs(cross(0, 2))).toBeLessThan(1e-9);
    expect(lines[1].at).toEqual(room.walls[1].line.at);
    // The slanted wall keeps its 45°.
    expect(lines[4]).toEqual(room.walls[4].line);
    // Five walls, five corners: no number of walls is assumed.
    const corners = roomOutline(room).corners!.map((c) => c.at);
    expect(corners).toHaveLength(5);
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

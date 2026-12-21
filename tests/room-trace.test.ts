import { describe, expect, it } from 'vitest';
import type { Opening } from '../src/floor-plan';
import type { Vec3 } from '../src/hull';
import { polygonArea, toModel } from '../src/room-layout';
import type { RoomCloud } from '../src/room-points';
import { parseTrace, planOfTrace, tracedRoom, type SessionTrace } from '../src/room-trace';

/**
 * A made-up 5 × 3 m room traced in a session space turned 30° from it, with its floor 1.4 m
 * below where the session started.
 */

const FLOOR_Y = -1.4;
const TURN = (30 * Math.PI) / 180;
const session = ([x, z]: [number, number]): Vec3 => [
  Math.cos(TURN) * x - Math.sin(TURN) * z + 2,
  FLOOR_Y,
  Math.sin(TURN) * x + Math.cos(TURN) * z - 1,
];
const ROOM: [number, number][] = [
  [0, 0],
  [5, 0],
  [5, 3],
  [0, 3],
];
const empty: RoomCloud = { points: new Float32Array(0), normals: new Float32Array(0), origins: new Float32Array(0) };
const door: Opening = { kind: 'door', wall: 0, fromM: 1, toM: 1.9, bottomM: 0, topM: 2.05 };
const window_: Opening = { kind: 'window', wall: 1, fromM: 0.5, toM: 1.7, bottomM: 0.9, topM: 2 };

const trace = (over: Partial<SessionTrace> = {}): SessionTrace => ({
  floorY: FLOOR_Y,
  corners: ROOM.map(session),
  heightM: 2.5,
  openings: [door, window_],
  openingsMarked: true,
  ...over,
});
const lengths = (outline: [number, number][]) =>
  outline.map((a, k) => {
    const b = outline[(k + 1) % outline.length];
    return Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 100) / 100;
  });

describe('tracedRoom', () => {
  it('lays the traced room out with its longer side along X, centered and counter-clockwise', () => {
    const room = tracedRoom(trace(), empty, [0], null)!;
    const { layout } = room;
    expect(layout.floorY).toBe(FLOOR_Y);
    expect(layout.ceilingY).toBeCloseTo(FLOOR_Y + 2.5);
    expect(layout).toMatchObject({ ceilingSeen: true, heightTaped: false, wallsFromFloor: false, wallSupport: 1 });
    expect(polygonArea(layout.outline)).toBeCloseTo(15);
    expect(lengths(layout.outline)).toEqual([5, 3, 5, 3]);
    const xs = layout.outline.map((p) => p[0]);
    const zs = layout.outline.map((p) => p[1]);
    expect(Math.max(...xs)).toBeCloseTo(2.5);
    expect(Math.min(...xs)).toBeCloseTo(-2.5);
    expect(Math.max(...zs)).toBeCloseTo(1.5);
    // The frame agrees with toModel: the traced corners land on the outline.
    const first = toModel(layout, trace().corners[0]);
    expect(first[1]).toBeCloseTo(0);
    expect(first[0]).toBeCloseTo(layout.outline[0][0]);
    expect(first[2]).toBeCloseTo(layout.outline[0][1]);
  });

  it('lays its columns out in the same frame as its outline', () => {
    const column = (
      [
        [0, 0],
        [0.4, 0],
        [0.4, 0.3],
        [0, 0.3],
      ] as [number, number][]
    ).map(session);
    const room = tracedRoom(trace({ columns: [column] }), empty, [0], null)!;
    expect(room.columns).toHaveLength(1);
    const [footprint] = room.columns;
    // The column sits in the room's first corner, its sides kept.
    expect(footprint[0][0]).toBeCloseTo(room.layout.outline[0][0]);
    expect(footprint[0][1]).toBeCloseTo(room.layout.outline[0][1]);
    expect(lengths(footprint)).toEqual([0.4, 0.3, 0.4, 0.3]);
    expect(tracedRoom(trace(), empty, [0], null)!.columns).toEqual([]);
  });

  it('puts the marked openings on their walls, as sure as can be', () => {
    const { openings } = tracedRoom(trace(), empty, [0], null)!;
    expect(openings).toHaveLength(4);
    expect(openings![0]).toEqual([
      { kind: 'door', offset: 1, width: expect.closeTo(0.9) as number, bottom: 0, height: 2.05, confidence: 1 },
    ]);
    expect(openings![1]).toEqual([
      {
        kind: 'window',
        offset: 0.5,
        width: expect.closeTo(1.2) as number,
        bottom: 0.9,
        height: expect.closeTo(1.1) as number,
        confidence: 1,
      },
    ]);
    expect(openings![2]).toEqual([]);
  });

  it('keeps each opening in its place when the room was traced clockwise', () => {
    // The same room the other way round: wall j now runs from corner j of the reversed list.
    const corners = [...ROOM].reverse().map(session);
    // Wall 1 runs (5,3)→(5,0) and wall 2 (5,0)→(0,0): the window and door, measured from their far ends.
    const openings: Opening[] = [
      { kind: 'door', wall: 2, fromM: 3.1, toM: 4, bottomM: 0, topM: 2.05 },
      { kind: 'window', wall: 1, fromM: 1.3, toM: 2.5, bottomM: 0.9, topM: 2 },
    ];
    const room = tracedRoom(trace({ corners, openings }), empty, [0], null)!;
    expect(polygonArea(room.layout.outline)).toBeGreaterThan(0);
    // Reversed back: the door is on the wall (0,0)→(5,0), 1 m from (0,0); the window 0.5 m up the next.
    const all = room.openings!.flatMap((list, k) => list.map((o) => ({ ...o, k })));
    const d = all.find((o) => o.kind === 'door')!;
    const w = all.find((o) => o.kind === 'window')!;
    expect(d.offset).toBeCloseTo(1);
    expect(d.width).toBeCloseTo(0.9);
    expect(w.offset).toBeCloseTo(0.5);
    expect(w.width).toBeCloseTo(1.2);
    expect(lengths(room.layout.outline)[d.k]).toBe(5);
    expect(lengths(room.layout.outline)[w.k]).toBe(3);
    expect(w.k).toBe((d.k + 1) % 4);
  });

  it('takes the height from the tape first, then the trace, then the points', () => {
    expect(tracedRoom(trace(), empty, [0], 2.62)!.layout).toMatchObject({ heightTaped: true });
    expect(tracedRoom(trace(), empty, [0], 2.62)!.layout.ceilingY).toBeCloseTo(FLOOR_Y + 2.62);
    // No height at all: the ceiling is looked for in the points (none here, so it is a guess).
    const guessed = tracedRoom(trace({ heightM: null }), empty, [0], null)!.layout;
    expect(guessed.ceilingSeen).toBe(false);
    expect(guessed.ceilingY).toBeGreaterThan(0);
  });

  it('leaves the openings to be found when they were not all marked', () => {
    expect(tracedRoom(trace({ openingsMarked: false }), empty, [0], null)!.openings).toBeNull();
  });

  it('marks none when the room has none', () => {
    const room = tracedRoom(trace({ openings: [] }), empty, [0], null)!;
    expect(room.openings).toEqual([[], [], [], []]);
  });

  it('clips openings to their wall and the height, and drops what is left too small', () => {
    const openings: Opening[] = [
      { kind: 'window', wall: 2, fromM: 4.5, toM: 6, bottomM: 2, topM: 3.2 },
      { kind: 'window', wall: 3, fromM: 2.95, toM: 3.4, bottomM: 1, topM: 2 },
    ];
    const room = tracedRoom(trace({ openings }), empty, [0], null)!;
    const all = room.openings!.flat();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ offset: 4.5, bottom: 2 });
    expect(all[0].width).toBeCloseTo(0.5);
    expect(all[0].height).toBeCloseTo(0.5);
  });

  it('gives up on outlines that cannot be a room', () => {
    const crossed = trace({
      corners: (
        [
          [0, 0],
          [5, 3],
          [5, 0],
          [0, 3],
        ] as [number, number][]
      ).map(session),
    });
    expect(tracedRoom(crossed, empty, [0], null)).toBeNull();
    const tiny = trace({ corners: ROOM.map(([x, z]) => session([x / 5, z / 5])) });
    expect(tracedRoom(tiny, empty, [0], null)).toBeNull();
  });
});

describe('tracedRoom under a sloping ceiling', () => {
  // High (2.6 m) over the first long wall, low (1.2 m) over the other: the slope runs across the 3 m side.
  const HEIGHTS = [2.6, 2.6, 1.2, 1.2];
  /** The height the layout gives over each traced corner, in the trace's order. */
  const heightsOverCorners = (t: SessionTrace) => {
    const { layout } = tracedRoom(t, empty, [0], 2.4)!;
    return t.corners.map((c) => {
      const [x, , z] = toModel(layout, c);
      const k = layout.outline.findIndex((q) => Math.hypot(q[0] - x, q[1] - z) < 1e-6);
      return layout.cornerHeights![k];
    });
  };

  it('keeps each corner its height, whichever way the room was traced', () => {
    expect(heightsOverCorners(trace({ cornerHeightsM: HEIGHTS }))).toEqual(HEIGHTS);
    const reversed = trace({ corners: [...ROOM].reverse().map(session), cornerHeightsM: [...HEIGHTS].reverse() });
    expect(heightsOverCorners(reversed)).toEqual([...HEIGHTS].reverse());
  });

  it("is as high as its highest corner; a taped height stays the room's height", () => {
    const { layout } = tracedRoom(trace({ cornerHeightsM: HEIGHTS }), empty, [0], 2.4)!;
    expect(layout.ceilingY).toBeCloseTo(FLOOR_Y + 2.6);
    expect(layout.heightTaped).toBe(true);
    expect(tracedRoom(trace(), empty, [0], null)!.layout.cornerHeights).toBeUndefined();
  });

  it('ends a door or window at the ceiling over it', () => {
    const room = tracedRoom(trace({ cornerHeightsM: HEIGHTS }), empty, [0], null)!;
    const w = room.openings!.flat().find((o) => o.kind === 'window')!;
    // Wall 1 falls from 2.6 to 1.2 m over 3 m: 1.807 m at the window's far end, 1.7 m along.
    expect(w.bottom + w.height).toBeCloseTo(2.6 - (1.4 * 1.7) / 3, 3);
    const d = room.openings!.flat().find((o) => o.kind === 'door')!;
    expect(d.height).toBeCloseTo(2.05);
  });

  it('lowers a round arch under the ceiling to a segmental one, keeping its springing line', () => {
    // On wall 1 from 0.5 to 1.5 m: the ceiling there is 1.9 m at its lower end; the arch
    // springs at 1.7 m and would rise 0.5 m, so 0.2 m are left.
    const arch: Opening = {
      kind: 'arch',
      wall: 1,
      fromM: 0.5,
      toM: 1.5,
      bottomM: 0,
      topM: 2.2,
      top: 'round',
      riseM: 0.5,
    };
    const room = tracedRoom(trace({ cornerHeightsM: HEIGHTS, openings: [arch] }), empty, [0], null)!;
    const a = room.openings!.flat()[0];
    const ceiling = 2.6 - (1.4 * 1.5) / 3;
    expect(a.height).toBeCloseTo(ceiling, 6);
    expect(a.rise).toBeCloseTo(ceiling - 1.7, 6);
  });
});

describe('tracedRoom with arches', () => {
  it('puts a round arch on its wall with its rise, and a flat one with none', () => {
    const round: Opening = {
      kind: 'arch',
      wall: 0,
      fromM: 2.5,
      toM: 3.7,
      bottomM: 0,
      topM: 2.4,
      top: 'round',
      riseM: 0.6,
    };
    const flat: Opening = { kind: 'arch', wall: 2, fromM: 1, toM: 2, bottomM: 0, topM: 2.1 };
    const { openings } = tracedRoom(trace({ openings: [round, flat] }), empty, [0], null)!;
    const all = openings!.flat();
    expect(all[0]).toMatchObject({ kind: 'arch', bottom: 0, height: 2.4, rise: 0.6 });
    expect(all[0].width).toBeCloseTo(1.2);
    expect(all[1]).toMatchObject({ kind: 'arch', height: 2.1 });
    expect(all[1]).not.toHaveProperty('rise');
  });

  it('reads stored arches back, and a trace from before arches as it was', () => {
    const arch: Opening = {
      kind: 'arch',
      wall: 0,
      fromM: 2.5,
      toM: 3.7,
      bottomM: 0,
      topM: 2.4,
      top: 'round',
      riseM: 0.6,
    };
    const stored = trace({ openings: [door, arch] });
    expect(parseTrace(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    expect(parseTrace(JSON.parse(JSON.stringify(trace())))!.openings).toEqual([door, window_]);
  });
});

describe('parseTrace', () => {
  it('reads a stored trace back', () => {
    expect(parseTrace(JSON.parse(JSON.stringify(trace())))).toEqual(trace());
    const sloped = trace({ cornerHeightsM: [2.6, 2.6, 1.2, 1.2] });
    expect(parseTrace(JSON.parse(JSON.stringify(sloped)))).toEqual(sloped);
    expect(parseTrace({ ...sloped, cornerHeightsM: [2.6, 1.2] })!.cornerHeightsM).toBeUndefined();
  });

  it('reads a translucent roof back, and nothing else as one', () => {
    const patio = trace({ ceiling: 'translucent' });
    expect(parseTrace(JSON.parse(JSON.stringify(patio)))).toEqual(patio);
    expect(parseTrace({ ...patio, ceiling: 'glass' })).not.toHaveProperty('ceiling');
  });

  it('gives its plan, with its heights and its roof', () => {
    const patio = trace({ ceiling: 'translucent', cornerHeightsM: [2.6, 2.6, 2.2, 2.2] });
    const plan = planOfTrace(patio, 7);
    expect(plan).toMatchObject({ ceiling: 'translucent', cornerHeightsM: [2.6, 2.6, 2.2, 2.2], createdAt: 7 });
    expect(planOfTrace(trace(), 7)).not.toHaveProperty('ceiling');
  });

  it('reads its columns back, and drops a damaged one', () => {
    const column = [
      [0, 0],
      [0.4, 0],
      [0.4, 0.4],
      [0, 0.4],
    ].map((p) => session(p as [number, number]));
    const withColumn = trace({ columns: [column] });
    expect(parseTrace(JSON.parse(JSON.stringify(withColumn)))).toEqual(withColumn);
    expect(parseTrace({ ...withColumn, columns: [column.slice(0, 3)] })).not.toHaveProperty('columns');
    expect(planOfTrace(withColumn, 7).columns).toHaveLength(1);
    expect(planOfTrace(trace(), 7)).not.toHaveProperty('columns');
  });

  it('rejects what is not a trace', () => {
    expect(parseTrace(null)).toBeNull();
    expect(parseTrace({ ...trace(), floorY: 'low' })).toBeNull();
    expect(parseTrace({ ...trace(), corners: trace().corners.slice(0, 2) })).toBeNull();
    expect(
      parseTrace({
        ...trace(),
        corners: [
          [0, 0],
          [1, 0, 0],
          [1, 0, 1],
        ],
      }),
    ).toBeNull();
  });

  it('drops bad openings and reads a missing height or step as not done', () => {
    const parsed = parseTrace({
      floorY: FLOOR_Y,
      corners: trace().corners,
      openings: [door, { ...door, wall: 9 }, { ...door, kind: 'hatch' }, { ...door, toM: 0.5 }],
    })!;
    expect(parsed.openings).toEqual([door]);
    expect(parsed.heightM).toBeNull();
    expect(parsed.openingsMarked).toBe(false);
  });
});

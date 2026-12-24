import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import {
  checkWalls,
  creaseAt,
  creaseHeight,
  EDGE_TOUCH,
  edgeTouch,
  fitTouchOffset,
  FLOOR_LINE,
  floorHeight,
  FloorLevel,
  floorLooksWrong,
  floorPoint,
  footPoints,
  footWall,
  heightOnWall,
  lineDistance,
  onTapeWall,
  TAPE_MARKS_ASKED,
  tapeGaps,
  tapeWall,
  touchPoint,
  touchWall,
  wallFromFloor,
  WALLS_ASKED,
  wallTestStep,
  type FloorLine,
  type TapeMark,
  type WallTestState,
} from '../src/floor-line';
import type { Vec3 } from '../src/hull';
import { PHOTO_DEPTH, photoMark, type ValueMap } from '../src/photo-depth';

const HEIGHT = 1.4;

/** A camera `HEIGHT` m above the floor (y = 0), looking along −Z, tilted down by `pitchDeg`. */
function camera(pitchDeg: number): ArPlace {
  const a = (-pitchDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return {
    view: [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, HEIGHT, 0, 1],
    projection: [3.3, 0, 0, 0, 0, 1.48, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0],
  };
}

/** A room: a wall `wall` m ahead (z = −wall) and the floor; optionally a box standing on the floor on the left. */
interface Room {
  wall: number;
  box?: { right: number; front: number; top: number };
}

/** Where the ray through a point of the picture meets the room, and its depth along the camera's axis. */
function cast(place: ArPlace, room: Room, x: number, y: number): { point: Vec3; depth: number } {
  const m = place.view;
  const p = place.projection;
  const dc: Vec3 = [(2 * x - 1 + p[8]) / p[0], (1 - 2 * y + p[9]) / p[5], -1];
  const d: Vec3 = [
    m[0] * dc[0] + m[4] * dc[1] + m[8] * dc[2],
    m[1] * dc[0] + m[5] * dc[1] + m[9] * dc[2],
    m[2] * dc[0] + m[6] * dc[1] + m[10] * dc[2],
  ];
  const o: Vec3 = [m[12], m[13], m[14]];
  let t = d[2] < 0 ? (-room.wall - o[2]) / d[2] : Infinity;
  if (d[1] < 0) t = Math.min(t, -o[1] / d[1]);
  if (room.box && d[2] < 0) {
    const tb = (-room.box.front - o[2]) / d[2];
    const at = [o[0] + tb * d[0], o[1] + tb * d[1]];
    if (tb > 0 && tb < t && at[0] <= room.box.right && at[1] <= room.box.top && at[1] >= 0) t = tb;
  }
  const point: Vec3 = [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];
  // The camera's axis is the view's −Z: the depth model's distance is along it.
  const depth = -((point[0] - o[0]) * m[8] + (point[1] - o[1]) * m[9] + (point[2] - o[2]) * m[10]);
  return { point, depth };
}

/** The model's map: an inverse depth with a scale and a shift it does not know, and a little noise. */
function modelMap(place: ArPlace, room: Room, scale = 2.2, shift = 0.7): ValueMap {
  const { inputWidth: width, inputHeight: height } = PHOTO_DEPTH;
  const data = new Float32Array(width * height);
  let seed = 11;
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      seed = (seed * 16807) % 2147483647;
      const { depth } = cast(place, room, (i + 0.5) / width, (j + 0.5) / height);
      data[j * width + i] = scale / depth + shift + 0.003 * (seed / 2147483647 - 0.5);
    }
  }
  return { data, width, height };
}

describe('floorHeight', () => {
  const up = (y: number) => ({ p: [0, y, -1] as Vec3, n: [0, 1, 0] as Vec3 });

  it('keeps the floor under a bed seen for longer, and ignores stray hits below it', () => {
    const level = new FloorLevel();
    level.add([-0.01, 0, 0, 0.01, 0, 0.005, -0.005, 0, 0.01, -0.01, 0, 0, 0.002, -0.002, 0].map(up), HEIGHT);
    level.add(
      Array.from({ length: 40 }, (_, i) => up(0.45 + (i % 3) * 0.005)),
      HEIGHT,
    );
    level.add([up(-0.3)], HEIGHT);
    expect(level.height()!).toBeCloseTo(0, 2);
    expect(new FloorLevel().height()).toBeNull();
  });

  it('takes the height of the hits facing up well below the camera', () => {
    const floor = [0.01, -0.01, 0, 0.02, -0.02].map((y) => ({ p: [0, y, -1] as Vec3, n: [0, 1, 0] as Vec3 }));
    const wall = { p: [0, 1, -2] as Vec3, n: [0, 0, 1] as Vec3 };
    const table = { p: [0, 1.2, -1] as Vec3, n: [0, 1, 0] as Vec3 };
    expect(floorHeight([...floor, wall, table], HEIGHT)).toBeCloseTo(0, 6);
    expect(floorHeight(floor.slice(0, 3), HEIGHT)).toBeNull();
  });
});

describe('creaseAt', () => {
  it('finds where the floor turns up into the wall, and nothing on a wall alone', () => {
    const place = camera(20);
    const y = creaseAt(modelMap(place, { wall: 2 }), 0.5);
    expect(y).not.toBeNull();
    // Where the wall's foot shows: the ray through it meets the floor at the wall.
    expect(cast(place, { wall: 2 }, 0.5, y! + 0.01).point[1]).toBeCloseTo(0, 1);
    expect(creaseAt(modelMap(camera(0), { wall: 1.2 }), 0.5)).toBeNull();
  });
});

describe('wallFromFloor', () => {
  for (const [wall, pitch] of [
    [1, 30],
    [2, 20],
    [3, 15],
  ]) {
    it(`measures a wall ${wall} m away, square to it, whatever the model's scale (tilted ${pitch}°)`, () => {
      const place = camera(pitch);
      const found = wallFromFloor(modelMap(place, { wall }), place, 0)!;
      expect(found).not.toBeNull();
      expect(found.distanceM).toBeCloseTo(wall, 1);
      expect(Math.abs(found.distanceM - wall)).toBeLessThan(0.02);
      expect(found.straightM).toBeLessThan(0.01);
    });
  }

  it('leaves out the columns where furniture hides the wall', () => {
    const place = camera(20);
    const room: Room = { wall: 2, box: { right: -0.15, front: 1.6, top: 0.5 } };
    const found = wallFromFloor(modelMap(place, room), place, 0)!;
    expect(found.used).toBeLessThan(found.creases);
    expect(Math.abs(found.distanceM - 2)).toBeLessThan(0.02);
  });

  it('gives nothing when the floor does not show', () => {
    const place = camera(0);
    expect(wallFromFloor(modelMap(place, { wall: 1.2 }), place, 0)).toBeNull();
  });
});

describe('both ways on a tilted phone', () => {
  it('measure the wall square to it, not along the camera', () => {
    const place = camera(20);
    const room = { wall: 2 };
    const map = modelMap(place, room);
    const hits: Vec3[] = [];
    for (let r = 0; r < 7; r++)
      for (let c = 0; c < 5; c++) hits.push(cast(place, room, (c + 0.5) / 5, (r + 0.5) / 7).point);
    const photo = photoMark(map, place, hits, null, 10);
    expect(Math.abs(photo.depthM! - 2)).toBeLessThan(0.03);
    expect(photo.axisM!).toBeGreaterThan(2.05);
    const floor = wallFromFloor(map, place, 0);
    expect(Math.abs(floor!.distanceM - 2)).toBeLessThan(0.02);
  });
});

describe('checkWalls', () => {
  // A wall's foot along z = −2 (normal facing the room), and a tape from it towards the camera.
  const wall = (shiftM = 0, turnDeg = 0): FloorLine => {
    const a = (turnDeg * Math.PI) / 180;
    return { at: [0, -2 + shiftM], normal: [-Math.sin(a), Math.cos(a)] };
  };
  const tape: TapeMark[] = [1, 2, 3].map((meters) => ({ meters, point: [0, -2 + meters] }));

  it('measures each tape mark from the wall and says how the wall moved between pictures', () => {
    const check = checkWalls([wall(0.01), wall(-0.01), wall(0.01), wall(-0.01)], tape);
    expect(check.errors).toHaveLength(4);
    expect(check.errors[0][0]).toBeCloseTo(-0.01, 6);
    expect(check.errors[1][2]).toBeCloseTo(0.01, 6);
    expect(check.worstM).toBeCloseTo(0.01, 6);
    expect(check.spreadM).toBeCloseTo(0.01, 6);
    expect(check.angleSpreadDeg).toBeCloseTo(0, 6);
    expect(check.verdict).toBe('good');
  });

  it('is poor when the wall wanders, and judges by the spread alone without a tape', () => {
    const wandering = [wall(0.1), wall(-0.1), wall(0, 5)];
    expect(checkWalls(wandering, tape).verdict).toBe('poor');
    const alone = checkWalls(wandering, []);
    expect(alone.worstM).toBeNull();
    // Off by 3 cm everywhere: usable, whatever the mark's distance.
    expect(checkWalls([wall(0.03), wall(0.03)], tape).verdict).toBe('usable');
    expect(alone.spreadM!).toBeGreaterThan(0.05);
    expect(alone.angleSpreadDeg!).toBeGreaterThan(1);
    expect(checkWalls([wall(0.02), wall(-0.02)], []).verdict).toBe('usable');
    expect(checkWalls([wall()], []).verdict).toBe('unknown');
  });

  it('reads a line the same either way round', () => {
    const flipped: FloorLine = { at: [3, -2], normal: [0, -1] };
    expect(checkWalls([wall(), flipped], tape).spreadM).toBeCloseTo(0, 6);
    expect(lineDistance(flipped, [0, 1])).toBeCloseTo(3, 6);
  });
});

describe('wallTestStep', () => {
  const at = (state: Partial<WallTestState>): WallTestState => ({
    located: true,
    floorFound: true,
    method: 'touch',
    tapeMarks: TAPE_MARKS_ASKED,
    measured: 0,
    pending: false,
    busy: false,
    ...state,
  });

  it('asks one thing at a time: get located, find the floor, then mark the tape', () => {
    expect(wallTestStep(at({ located: false, floorFound: false }))).toEqual({
      key: 'wallTest.step.locate',
      target: null,
      action: null,
    });
    expect(wallTestStep(at({ floorFound: false, tapeMarks: 0 }))).toEqual({
      key: 'wallTest.step.floor',
      target: 'floor',
      action: null,
    });
    expect(wallTestStep(at({ tapeMarks: 0 }))).toEqual({
      key: 'wallTest.step.tape',
      values: { meters: 1 },
      target: 'tape',
      action: 'tape',
    });
    expect(wallTestStep(at({ tapeMarks: 2 })).values).toEqual({ meters: 3 });
    expect(wallTestStep(at({ busy: true }))).toMatchObject({ key: 'wallTest.step.busy', action: null });
  });

  it("then measures the tape's wall the chosen way, naming the measurement and the point", () => {
    expect(wallTestStep(at({}))).toEqual({
      key: 'wallTest.step.touch.first',
      values: { n: 1, asked: WALLS_ASKED },
      target: 'wall',
      action: 'touch',
    });
    expect(wallTestStep(at({ pending: true }))).toMatchObject({
      key: 'wallTest.step.touch.second',
      values: { n: 1, asked: WALLS_ASKED },
    });
    expect(wallTestStep(at({ measured: 1 }))).toMatchObject({ key: 'wallTest.step.touch.again', values: { n: 2 } });
    expect(wallTestStep(at({ method: 'foot', measured: 2, pending: true }))).toEqual({
      key: 'wallTest.step.foot.second',
      values: { n: 3, asked: WALLS_ASKED },
      target: 'foot',
      action: 'foot',
    });
    expect(wallTestStep(at({ method: 'photo' }))).toMatchObject({
      key: 'wallTest.step.photo.first',
      target: 'foot',
      action: 'photo',
    });
    expect(wallTestStep(at({ method: 'photo', measured: 3 })).key).toBe('wallTest.step.photo.again');
  });

  it('is done after the measurements asked for, and still lets the user measure more', () => {
    expect(wallTestStep(at({ method: 'foot', measured: WALLS_ASKED + 1 }))).toEqual({
      key: 'wallTest.step.done',
      values: { n: WALLS_ASKED + 1 },
      target: null,
      action: 'foot',
    });
    // A measurement begun after that still asks for its second point.
    expect(wallTestStep(at({ measured: WALLS_ASKED, pending: true })).key).toBe('wallTest.step.touch.second');
  });
});

describe('the guards of the wall test', () => {
  // A tape from the wall at z = −2 towards the camera.
  const tape: TapeMark[] = [1, 2, 3].map((meters) => ({ meters, point: [0, -2 + meters] }));
  const line = (offM: number, turnDeg: number): FloorLine => {
    const a = (turnDeg * Math.PI) / 180;
    return { at: [0, -2 + offM], normal: [Math.sin(a), Math.cos(a)] };
  };

  it("takes a wall square with the tape near its zero as the tape's wall, either way round", () => {
    expect(onTapeWall(line(0.05, 2), tape)).toEqual({ ok: true });
    expect(onTapeWall({ at: [1, -2], normal: [0, -1] }, tape)).toEqual({ ok: true });
  });

  it('turns down another wall: turned from the tape, or away from where it starts', () => {
    // On the phone: the curtain in front of the wall, 17° off; a wall 0.9 m beyond; the side wall.
    expect(onTapeWall(line(0, 17), tape)).toMatchObject({ ok: false, reason: 'turned', deg: expect.closeTo(17, 6) });
    expect(onTapeWall(line(-0.9, 0), tape)).toMatchObject({ ok: false, reason: 'far', offM: expect.closeTo(0.9, 6) });
    expect(onTapeWall({ at: [2.5, 0], normal: [1, 0] }, tape)).toMatchObject({ ok: false, reason: 'turned' });
    // Without two tape marks there is nothing to check against.
    expect(onTapeWall(line(0, 30), tape.slice(0, 1))).toBeNull();
  });

  it('tells tape marks that agree from ones misread', () => {
    // ARCore's scale 1.7 % short reads every meter alike.
    const scaled = tape.map((m) => ({ ...m, point: [0, (-2 + m.meters) * 0.983] as [number, number] }));
    expect(tapeGaps(scaled)).toEqual({ gapsM: [expect.closeTo(0.983, 6), expect.closeTo(0.983, 6)], even: true });
    // On the phone: 0.915 m, then 1.044 m.
    const misread: TapeMark[] = [
      { meters: 1, point: [0, -0.475] },
      { meters: 2, point: [0, 0.44] },
      { meters: 3, point: [0, 1.484] },
    ];
    expect(tapeGaps(misread)).toMatchObject({ even: false });
    expect(tapeGaps(tape.slice(0, 2))).toBeNull();
  });

  it('finds a floor the phone would be held more than 2 m above impossible', () => {
    expect(floorLooksWrong(1.4)).toBe(false);
    expect(floorLooksWrong(2.24)).toBe(true);
  });

  it('forgets the floor seen, to find it again', () => {
    const level = new FloorLevel();
    const hits = Array.from({ length: 200 }, () => ({ p: [0, -2.2, 0] as Vec3, n: [0, 1, 0] as Vec3 }));
    level.add(hits, 0);
    expect(level.height()).toBeCloseTo(-2.2, 2);
    level.reset();
    expect(level.height()).toBeNull();
  });
});

describe('floorPoint', () => {
  it('finds the point of the floor under the reticle, and none looking up or too far', () => {
    // Looking 45° down from 1.4 m: the middle of the picture meets the floor 1.4 m ahead.
    const point = floorPoint(camera(45), 0);
    expect(point![0]).toBeCloseTo(0, 6);
    expect(point![1]).toBeCloseTo(-1.4, 6);
    // A floor 10 cm higher is met sooner.
    expect(floorPoint(camera(45), 0.1)![1]).toBeCloseTo(-1.3, 6);
    expect(floorPoint(camera(-10), 0)).toBeNull();
    expect(floorPoint(camera(5), 0)).toBeNull();
  });
});

describe('footWall', () => {
  it('puts the wall through two points of its foot, and none through points too close', () => {
    const wall = footWall([-0.5, -2], [0.5, -2])!;
    expect(lineDistance(wall, [0, 1])).toBeCloseTo(3, 6);
    expect(lineDistance(wall, [3, 0])).toBeCloseTo(2, 6);
    // A slanted foot: the tape square to it reads the same either way round.
    const slanted = footWall([0, 0], [1, 1])!;
    expect(lineDistance(slanted, [0, 2])).toBeCloseTo(Math.SQRT2, 6);
    expect(lineDistance(footWall([1, 1], [0, 0])!, [0, 2])).toBeCloseTo(Math.SQRT2, 6);
    expect(footWall([0, 0], [FLOOR_LINE.footGapM - 0.01, 0])).toBeNull();
    // Marked with the reticle, the foot agrees with the tape.
    const marks: TapeMark[] = [1, 2, 3].map((meters) => ({ meters, point: [0.2, -2 + meters] }));
    expect(checkWalls([wall], marks).worstM).toBeCloseTo(0, 6);
  });
});

describe('the phone edge against a wall', () => {
  /**
   * A phone held upright with its right edge on the wall's foot line z = -2 at x, turned `turnDeg`
   * from square to the wall and tilted `tiltDeg` sideways, its camera `offsetM` from that edge.
   */
  function touching(x: number, offsetM: number, turnDeg = 0, tiltDeg = 0): ArPlace {
    const q = (turnDeg * Math.PI) / 180;
    const r = (tiltDeg * Math.PI) / 180;
    // Right axis towards the wall (-z) when square; up axis tilted sideways about the view axis.
    const right: Vec3 = [Math.sin(q) * Math.cos(r), -Math.sin(r), -Math.cos(q) * Math.cos(r)];
    const up: Vec3 = [Math.sin(q) * Math.sin(r), Math.cos(r), -Math.cos(q) * Math.sin(r)];
    const back: Vec3 = [
      right[1] * up[2] - right[2] * up[1],
      right[2] * up[0] - right[0] * up[2],
      right[0] * up[1] - right[1] * up[0],
    ];
    // The camera is the edge's point moved back along the right axis.
    const p: Vec3 = [x - right[0] * offsetM, 1.2, -2 - right[2] * offsetM];
    return { view: [...right, 0, ...up, 0, ...back, 0, ...p, 1], projection: [] } as unknown as ArPlace;
  }
  const marks: TapeMark[] = [1, 2, 3].map((meters) => ({ meters, point: [0.3, -2 + meters] }));

  it('puts the wall at the edge, however the phone is turned', () => {
    const a = edgeTouch(touching(-0.4, 0.025, 12))!;
    const b = edgeTouch(touching(0.6, 0.025, -8))!;
    expect(touchPoint(a, 0.025)[1]).toBeCloseTo(-2, 6);
    const wall = touchWall(a, b, 0.025)!;
    expect(lineDistance(wall, [0, 1])).toBeCloseTo(3, 6);
    // Taken at the camera itself, the wall comes out the offset nearer.
    expect(lineDistance(touchWall(a, b, 0)!, [0, 1])).toBeLessThan(2.99);
    expect(touchWall(a, edgeTouch(touching(-0.3, 0.025))!, 0.025)).toBeNull();
  });

  it('takes no touch with the phone lying or sideways', () => {
    expect(edgeTouch(touching(0, 0.02, 0, 10))).not.toBeNull();
    expect(edgeTouch(touching(0, 0.02, 0, EDGE_TOUCH.maxTiltDeg + 5))).toBeNull();
  });

  it("finds the phone's camera-to-edge offset from the tape", () => {
    const pairs = [
      [edgeTouch(touching(-0.5, 0.031, 5))!, edgeTouch(touching(0.5, 0.031, -5))!],
      [edgeTouch(touching(-0.2, 0.031, 15))!, edgeTouch(touching(0.7, 0.031))!],
    ] as const;
    const fit = fitTouchOffset(pairs, marks)!;
    expect(fit.offsetM).toBeCloseTo(0.031, 3);
    expect(fit.worstM).toBeLessThan(0.002);
    expect(fitTouchOffset(pairs, [])).toBeNull();
  });
});

describe('footPoints', () => {
  it('says how many creases were found and cast onto the floor', () => {
    const place = camera(20);
    const map = modelMap(place, { wall: 2 });
    const foot = footPoints(map, place, 0);
    expect(foot).toHaveLength(FLOOR_LINE.columns);
    for (const crease of foot) expect(crease.point![1]).toBeCloseTo(-2, 1);
    // The wall keeps the creases its line went through, and says where they were in the picture.
    const wall = wallFromFloor(map, place, 0)!;
    expect(wall.foot.filter((c) => c.kept)).toHaveLength(wall.used);
    expect(wall.foot[0].x).toBeCloseTo(FLOOR_LINE.fromX, 6);
    expect(wall.foot[0].y).toBeGreaterThan(0.5);
  });
});

describe('tapeWall, heightOnWall and creaseHeight', () => {
  it('puts the wall where the tape starts, and says how high up it the creases were', () => {
    // A tape from the wall at z = −2 towards the camera, a little crooked in its points.
    const marks: TapeMark[] = [
      { meters: 3, point: [0.01, 1] },
      { meters: 1, point: [0, -1] },
      { meters: 2, point: [-0.01, 0] },
    ];
    const wall = tapeWall(marks)!;
    expect(lineDistance(wall, [0, -2])).toBeLessThan(0.01);
    expect(Math.abs(wall.normal[1])).toBeCloseTo(1, 3);
    expect(tapeWall(marks.slice(0, 1))).toBeNull();

    // Looking 20° down from 1.4 m: the middle of the picture meets the wall 2 m away at 1.4 − 2 tan 20°.
    const place = camera(20);
    const expected = HEIGHT - 2 * Math.tan((20 * Math.PI) / 180);
    expect(heightOnWall(place, 0.5, 0.5, wall, 0)!).toBeCloseTo(expected, 2);
    expect(heightOnWall(place, 0.5, 0.5, { at: [0, 2], normal: [0, 1] }, 0)).toBeNull();

    // The model's creases at the wall's foot are at the floor; cast onto a plane 10 cm up, the wall comes nearer.
    const map = modelMap(place, { wall: 2 });
    const found = wallFromFloor(map, place, 0)!;
    expect(Math.abs(creaseHeight(found.foot, place, wall, 0)!)).toBeLessThan(0.03);
    const raised = wallFromFloor(map, place, 0.1)!;
    expect(raised.distanceM).toBeLessThan(found.distanceM - 0.1);
  });
});

import { describe, expect, it } from 'vitest';
import { detectFeatures, toGrey } from '../src/features';
import { readGlb } from '../src/glb';
import { parseModelResult, type ModelResult } from '../src/model-format';
import { PhoneProcessError } from '../src/phone-object';
import { buildRoomModel, MIN_ROOM_PHOTOS, type RoomShot } from '../src/room-model';
import {
  DOOR,
  makeScene,
  PHOTO_H,
  PHOTO_W,
  placeAt,
  random,
  render,
  ROOM,
  toSession,
  TABLE,
  walkHits,
  walkPoses,
  WINDOW,
  type SceneOptions,
} from './synthetic-room';

/**
 * Whole rooms as the phone processes them: photos rendered along a walk with the poses AR
 * tracking would give, and AR hits like ARCore's (`synthetic-room.ts`). The room is 4.2 × 3.4 ×
 * 2.5 m with an open door, a window, a picture on a wall and a table.
 */

const full = { width: PHOTO_W, height: PHOTO_H, data: new Uint8Array(PHOTO_W * PHOTO_H).fill(1) };

function shoot(options: SceneOptions = {}): RoomShot[] {
  const scene = makeScene(options);
  const poses = walkPoses();
  const hits = walkHits(scene, poses, random(7));
  return poses.map((pose, i) => {
    const place = placeAt(pose.eye, pose.yaw, pose.pitch);
    const data = render(scene, place);
    return {
      place,
      image: { width: PHOTO_W, height: PHOTO_H, data },
      features: detectFeatures(toGrey(data, PHOTO_W, PHOTO_H), full, 500, 5),
      featureSize: { width: PHOTO_W, height: PHOTO_H },
      surface: hits[i],
    };
  });
}

const options = { generator: 'Room Scanner test', engineVersion: 'phone-test', now: new Date('2026-01-02T03:04:05Z') };
const capture = (photos: number, measures: { key: string; valueCm: number | null }[] = []) => ({
  roomId: 'room-1',
  roomName: 'Sample room',
  floor: '',
  measures,
  photos,
});
const run = (shots: RoomShot[], measures: { key: string; valueCm: number | null }[] = []) =>
  buildRoomModel(capture(shots.length, measures), shots, options);

/** Lengths of the walls, sorted, centimeters. */
const wallLengths = (r: ModelResult) => r.walls.map((w) => w.length.valueCm!).sort((a, b) => a - b);
const near = (value: number | null, target: number, tolerance: number) => {
  expect(value).not.toBeNull();
  expect(Math.abs(value! - target)).toBeLessThanOrEqual(tolerance);
};

/** The checks every good room must pass: its size, its door and its window, and nothing else. */
function expectSampleRoom(result: ModelResult, { door = true } = {}) {
  near(result.dimensions.length.valueCm, ROOM.length * 100, 5);
  near(result.dimensions.width.valueCm, ROOM.width * 100, 5);
  near(result.dimensions.height.valueCm, ROOM.height * 100, 5);
  expect(result.outline).toHaveLength(4);
  expect(wallLengths(result)).toHaveLength(4);
  const windows = result.openings.filter((o) => o.kind === 'window');
  const doors = result.openings.filter((o) => o.kind === 'door');
  // The picture on the wall is not a window.
  expect(windows).toHaveLength(1);
  const [win] = windows;
  near(win.width.valueCm, (WINDOW.z1 - WINDOW.z0) * 100, 6);
  near(win.height.valueCm, (WINDOW.top - WINDOW.bottom) * 100, 6);
  near(win.bottom, WINDOW.bottom, 0.06);
  // On a 3.4 m wall, 1.0 m from one end (either end, depending on the wall's direction).
  const winWall = result.walls.find((w) => w.id === win.wallId)!;
  near(winWall.length.valueCm, ROOM.width * 100, 5);
  expect(
    Math.min(
      Math.abs(win.offset - WINDOW.z0),
      Math.abs(ROOM.width - win.offset - win.width.valueCm! / 100 - WINDOW.z0),
    ),
  ).toBeLessThan(0.06);
  if (!door) return;
  expect(doors).toHaveLength(1);
  const [d] = doors;
  near(d.width.valueCm, (DOOR.x1 - DOOR.x0) * 100, 6);
  near(d.height.valueCm, DOOR.top * 100, 6);
  expect(d.bottom).toBe(0);
  const doorWall = result.walls.find((w) => w.id === d.wallId)!;
  near(doorWall.length.valueCm, ROOM.length * 100, 5);
  expect(
    Math.min(Math.abs(d.offset - DOOR.x0), Math.abs(ROOM.length - d.offset - d.width.valueCm! / 100 - DOOR.x0)),
  ).toBeLessThan(0.06);
}

describe('buildRoomModel', () => {
  const shots = shoot();
  let made: ReturnType<typeof run> | null = null;
  const sample = () => (made ??= run(shots));

  it('finds the walls, the door and the window of a rendered room, and its table', () => {
    const { result } = sample();
    expectSampleRoom(result);
    expect(result.scale).toMatchObject({ status: 'ESTIMATED', factor: 1, sources: ['arTracking'] });
    expect(result.dimensions.length.status).toBe('ESTIMATED');
    expect(result.warnings).toEqual([]);
    // The table: 1.0 × 0.8 m, 0.75 m high.
    expect(result.objects).toHaveLength(1);
    const [table] = result.objects;
    near(Math.max(table.sx, table.sz), TABLE.x1 - TABLE.x0, 0.15);
    near(Math.min(table.sx, table.sz), TABLE.z1 - TABLE.z0, 0.15);
    near(table.sy, TABLE.top, 0.03);
    // The outline runs counter-clockwise, and each wall goes from one corner to the next.
    const area = result.outline.reduce((sum, [x0, z0], k) => {
      const [x1, z1] = result.outline[(k + 1) % result.outline.length];
      return sum + x0 * z1 - x1 * z0;
    }, 0);
    expect(area).toBeGreaterThan(0);
    result.walls.forEach((w, k) => expect(w.a).toEqual(result.outline[k]));
  }, 120_000);

  it('writes a textured GLB whose result reads back', () => {
    const { glb, result } = sample();
    const { json } = readGlb(glb);
    // Floor, ceiling and four walls, each with its own picture.
    expect(json.materials).toHaveLength(6);
    expect(json.images).toHaveLength(6);
    expect(parseModelResult(json.extras?.roomScanner)).toEqual(result);
  }, 120_000);

  it('uses the traced corners and the marked door and window when the walk began with a trace', () => {
    const corners: [number, number][] = [
      [0, 0],
      [ROOM.length, 0],
      [ROOM.length, ROOM.width],
      [0, ROOM.width],
    ];
    const trace = {
      floorY: toSession([0, 0, 0])[1],
      corners: corners.map(([x, z]) => toSession([x, 0, z])),
      heightM: ROOM.height,
      openings: [
        { kind: 'door' as const, wall: 0, fromM: DOOR.x0, toM: DOOR.x1, bottomM: 0, topM: DOOR.top },
        {
          kind: 'window' as const,
          wall: 1,
          fromM: WINDOW.z0,
          toM: WINDOW.z1,
          bottomM: WINDOW.bottom,
          topM: WINDOW.top,
        },
      ],
      openingsMarked: true,
    };
    const { result } = buildRoomModel(capture(shots.length), shots, { ...options, trace });
    expectSampleRoom(result);
    expect(result.openings.every((o) => o.confidence === 1)).toBe(true);
    expect(result.warnings).toEqual([]);
  }, 120_000);

  it('finds the walls in the photos when the trace cannot be a room', () => {
    const point = toSession([1, 0, 1]);
    const trace = {
      floorY: point[1],
      corners: [point, point, point],
      heightM: null,
      openings: [],
      openingsMarked: true,
    };
    const { result } = buildRoomModel(capture(shots.length), shots, { ...options, trace });
    expectSampleRoom(result);
  }, 120_000);

  it('works from the photos alone when the capture kept no AR hits', () => {
    const { result } = run(shots.map((s) => ({ ...s, surface: [] })));
    expectSampleRoom(result);
  }, 120_000);

  it('labels taped values MEASURED and uses a taped height', () => {
    const { result } = run(shots, [
      { key: 'length', valueCm: 421 },
      { key: 'height', valueCm: 252 },
    ]);
    expect(result.dimensions.length).toEqual({ valueCm: 421, status: 'MEASURED' });
    expect(result.dimensions.height).toEqual({ valueCm: 252, status: 'MEASURED' });
    expect(result.walls[0].height).toBeCloseTo(2.52, 2);
    expect(result.scale.sources).toEqual(['arTracking', 'length']);
  }, 120_000);

  it('refuses captures with too few photos', () => {
    expect(() => run(shots.slice(0, MIN_ROOM_PHOTOS - 1))).toThrow(PhoneProcessError);
  });

  it('finds a closed door from its leaf', () => {
    expectSampleRoom(run(shoot({ closedDoor: true })).result);
  }, 120_000);

  it('finds plain walls from AR tracking', () => {
    expectSampleRoom(run(shoot({ wallContrast: 3 })).result);
  }, 120_000);

  it('warns when plain walls were found neither in the photos nor by AR tracking', () => {
    const { result } = run(shoot({ wallContrast: 3, wallHits: false }));
    expect(result.warnings).toContain('wallsNotFound');
  }, 120_000);
});

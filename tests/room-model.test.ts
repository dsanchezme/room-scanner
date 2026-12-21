import { describe, expect, it } from 'vitest';
import { detectFeatures, toGrey } from '../src/features';
import { readGlb } from '../src/glb';
import { parseModelResult, type ModelResult } from '../src/model-format';
import { PhoneProcessError } from '../src/phone-object';
import { boxInPhoto } from '../src/photo-kinds';
import { buildRoomModel, MIN_ROOM_PHOTOS, type RoomShot } from '../src/room-model';
import { chroma, FALLBACK, fromHex, hex } from '../src/surface-color';
import {
  DOOR,
  makeScene,
  PHOTO_H,
  PHOTO_W,
  placeAt,
  random,
  render,
  ROOM,
  TABLE,
  toSession,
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

  it('names the table from the photos when the detector agrees on it, and keeps the size guess otherwise', () => {
    // The detector's answer in each photo the table shows in: "dining table", a little off; and a
    // stray "bed" in a few photos, as a real detector gives now and then.
    const corners = [TABLE.x0, TABLE.x1].flatMap((x) =>
      [TABLE.z0, TABLE.z1].flatMap((z) => [toSession([x, 0, z]), toSession([x, TABLE.top, z])]),
    );
    const detected = shots.map((shot, i) => {
      const rect = boxInPhoto(corners, shot.place);
      if (!rect) return shot;
      const label = i % 9 === 0 ? 'bed' : 'dining table';
      return { ...shot, detections: [{ label, score: 0.7, ...rect, w: rect.w * 0.9 }] };
    });
    expect(detected.filter((s) => s.detections).length).toBeGreaterThan(5);
    const { result } = run(detected);
    expect(result.objects).toHaveLength(1);
    expect(result.objects[0].seen?.kind).toBe('table');
    expect(result.objects[0].seen!.photos).toBeGreaterThanOrEqual(3);
    // Without detections: no kind from the photos.
    expect(sample().result.objects[0].seen).toBeUndefined();
  }, 120_000);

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

  it('writes a GLB whose result reads back', () => {
    const { glb, result } = sample();
    const { json } = readGlb(glb);
    // Floor, ceiling, four walls, the door's leaf and the window's glass, each its own material.
    expect(json.materials).toHaveLength(8);
    expect(json.images).toHaveLength(8);
    expect((json.materials as { name: string }[]).map((m) => m.name).sort()).toEqual(
      ['ceiling', 'door-1', 'floor', 'wall-1', 'wall-2', 'wall-3', 'wall-4', 'window-1'].sort(),
    );
    expect(parseModelResult(json.extras?.roomScanner)).toEqual(result);
  }, 120_000);

  it('finds the tiles of a tiled floor, and their size', () => {
    const { result } = run(shoot({ floorTiles: 0.5 }));
    const floor = result.finishes!.find((f) => f.part === 'floor')!;
    expect(floor.pattern?.kind).toBe('tiles');
    for (const size of floor.pattern!.sizes) {
      near(size.valueCm, 50, 3);
      expect(size.status).toBe('ESTIMATED');
    }
    // The tiles' own color, not darkened by the joints.
    const [r, g, b] = fromHex(floor.color)!;
    expect(Math.hypot(r - 205, g - 200, b - 190)).toBeLessThan(20);
  }, 120_000);

  it('gives each wall, the floor and the ceiling its own solid color', () => {
    const { result } = sample();
    const finishes = result.finishes!;
    const color = (part: string) => fromHex(finishes.find((f) => f.part === part)!.color)!;
    const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // The rendered room's walls: each found among the model's, within the pattern painted on them.
    const walls = result.walls.map((w) => color(w.id));
    for (const painted of [
      [190, 170, 140],
      [160, 180, 190],
      [200, 160, 160],
      [170, 190, 150],
    ]) {
      expect(Math.min(...walls.map((c) => distance(c, painted)))).toBeLessThan(30);
    }
    expect(distance(color('floor'), [150, 110, 80])).toBeLessThan(30);
    // Its squares of random tones are no tiles.
    expect(finishes.find((f) => f.part === 'floor')?.pattern).toBeUndefined();
    // The ceiling is nearly white: it sets the white balance.
    expect(chroma(color('ceiling'))).toBeLessThan(0.03);
    expect(finishes.find((f) => f.part === 'window-1')?.color).toBe(hex(FALLBACK.glass));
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

  it('draws a translucent roof see-through, in no color from the photos', () => {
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
      ceiling: 'translucent' as const,
      openings: [],
      openingsMarked: true,
    };
    const { glb, result } = buildRoomModel(capture(shots.length), shots, { ...options, trace });
    expect(result.finishes!.find((f) => f.part === 'ceiling')).toEqual({
      part: 'ceiling',
      color: hex(FALLBACK.roof),
      translucent: true,
    });
    const materials = readGlb(glb).json.materials as { name: string; alphaMode?: string }[];
    expect(materials.find((m) => m.name === 'ceiling')!.alphaMode).toBe('BLEND');
    expect(materials.find((m) => m.name === 'floor')!.alphaMode).toBeUndefined();
    expect(parseModelResult(result)!.finishes!.find((f) => f.part === 'ceiling')!.translucent).toBe(true);
  }, 120_000);

  it("stands a marked column from the floor to the ceiling, its faces out, in its wall's color", () => {
    const corners: [number, number][] = [
      [0, 0],
      [ROOM.length, 0],
      [ROOM.length, ROOM.width],
      [0, ROOM.width],
    ];
    const column: [number, number][] = [
      [0, 0],
      [0.4, 0],
      [0.4, 0.3],
      [0, 0.3],
    ];
    const trace = {
      floorY: toSession([0, 0, 0])[1],
      corners: corners.map(([x, z]) => toSession([x, 0, z])),
      heightM: ROOM.height,
      columns: [column.map(([x, z]) => toSession([x, 0, z]))],
      openings: [],
      openingsMarked: true,
    };
    const { glb, result } = buildRoomModel(capture(shots.length), shots, { ...options, trace });
    expect(result.columns).toHaveLength(1);
    const [c] = result.columns!;
    expect(c.id).toBe('column-1');
    expect(c.height).toBeCloseTo(ROOM.height, 2);
    expect(c.sides.map((s) => s.status)).toEqual(['ESTIMATED', 'ESTIMATED']);
    expect(c.sides.map((s) => s.valueCm).sort()).toEqual([30, 40]);
    // Clockwise, the other way to the outline: walking round it the room is on the left.
    const turn = (ps: [number, number][]) =>
      ps.reduce((s, p, k) => s + p[0] * ps[(k + 1) % ps.length][1] - ps[(k + 1) % ps.length][0] * p[1], 0);
    expect(Math.sign(turn(c.corners))).toBe(-Math.sign(turn(result.outline)));
    // Its color is one of its walls'.
    const color = result.finishes!.find((f) => f.part === 'column-1')!.color;
    expect(result.walls.map((w) => result.finishes!.find((f) => f.part === w.id)!.color)).toContain(color);
    const materials = readGlb(glb).json.materials as { name: string }[];
    expect(materials.map((m) => m.name)).toContain('column-1');
    expect(parseModelResult(JSON.parse(JSON.stringify(result)))!.columns).toEqual(result.columns);
  }, 120_000);

  it('leaves a marked arch open: a round hole, with no panel and no color', () => {
    const corners: [number, number][] = [
      [0, 0],
      [ROOM.length, 0],
      [ROOM.length, ROOM.width],
      [0, ROOM.width],
    ];
    // The open door marked as a round-topped arch: springing 0.4 m under its top.
    const rise = Math.min(0.4, (DOOR.x1 - DOOR.x0) / 2);
    const trace = {
      floorY: toSession([0, 0, 0])[1],
      corners: corners.map(([x, z]) => toSession([x, 0, z])),
      heightM: ROOM.height,
      openings: [
        {
          kind: 'arch' as const,
          wall: 0,
          fromM: DOOR.x0,
          toM: DOOR.x1,
          bottomM: 0,
          topM: DOOR.top,
          top: 'round' as const,
          riseM: rise,
        },
      ],
      openingsMarked: true,
    };
    const { glb, result } = buildRoomModel(capture(shots.length), shots, { ...options, trace });
    expect(result.openings).toHaveLength(1);
    const [arch] = result.openings;
    expect(arch).toMatchObject({ id: 'arch-1', kind: 'arch', bottom: 0, top: 'round', confidence: 1 });
    near(arch.rise!.valueCm, rise * 100, 1);
    near(arch.height.valueCm, DOOR.top * 100, 1);
    expect(result.finishes!.some((f) => f.part === 'arch-1')).toBe(false);
    const { json } = readGlb(glb);
    // Floor, ceiling and four walls: nothing fills the arch.
    expect((json.materials as { name: string }[]).map((m) => m.name).sort()).toEqual(
      ['ceiling', 'floor', 'wall-1', 'wall-2', 'wall-3', 'wall-4'].sort(),
    );
    expect(parseModelResult(json.extras?.roomScanner)).toEqual(result);
  }, 120_000);

  it('follows a sloping ceiling traced corner by corner', () => {
    const corners: [number, number][] = [
      [0, 0],
      [ROOM.length, 0],
      [ROOM.length, ROOM.width],
      [0, ROOM.width],
    ];
    // Full height over the door's wall, 1.6 m over the far one: the window's wall slopes.
    const cornerHeightsM = [2.5, 2.5, 1.6, 1.6];
    const trace = {
      floorY: toSession([0, 0, 0])[1],
      corners: corners.map(([x, z]) => toSession([x, 0, z])),
      heightM: 2.5,
      cornerHeightsM,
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
    const { glb, result } = buildRoomModel(capture(shots.length), shots, { ...options, trace });
    near(result.dimensions.height.valueCm, 250, 1);
    const tops = result.walls.map((w) => w.heights!.map((h) => Math.round(h * 100)));
    expect(tops.flat().sort()).toEqual([160, 160, 160, 160, 250, 250, 250, 250]);
    expect(tops.filter(([a, b]) => a !== b)).toHaveLength(2);
    // The window ends under the ceiling: 2.5 m falling to 1.6 m over 3.4 m, at 2.2 m along.
    const win = result.openings.find((o) => o.kind === 'window')!;
    near(win.bottom * 100 + win.height.valueCm!, 250 - (90 * WINDOW.z1) / ROOM.width, 1);
    near(result.openings.find((o) => o.kind === 'door')!.height.valueCm, DOOR.top * 100, 1);
    // The ceiling in the GLB slopes from 1.6 to 2.5 m.
    const { json } = readGlb(glb);
    const materials = (json.materials as { name: string }[]).map((m) => m.name);
    const primitives = (
      json.meshes as { primitives: { material: number; attributes: { POSITION: number } }[] }[]
    ).flatMap((m) => m.primitives);
    const ceiling = primitives.find((p) => materials[p.material] === 'ceiling')!;
    const accessor = (json.accessors as { min: number[]; max: number[] }[])[ceiling.attributes.POSITION];
    expect(accessor.min[1]).toBeCloseTo(1.6, 2);
    expect(accessor.max[1]).toBeCloseTo(2.5, 2);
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

import { describe, expect, it } from 'vitest';
import { archiveName, buildManifest, MANIFEST_VERSION, maskFileName, photoFileName } from '../src/export';
import { newObject, newRoom, type Shot } from '../src/db';

describe('photoFileName', () => {
  it('zero-pads to at least three digits', () => {
    expect(photoFileName(0, 12)).toBe('photos/001.jpg');
    expect(photoFileName(1233, 1500)).toBe('photos/1234.jpg');
  });
});

describe('maskFileName', () => {
  it('names the mask after its photo', () => {
    expect(maskFileName(0, 12)).toBe('masks/001.png');
  });
});

describe('archiveName', () => {
  it('strips accents and unsafe characters', () => {
    expect(archiveName({ floor: '2', name: 'Café / Crème brûlée' })).toBe('capture-2-Cafe_Creme_brulee.zip');
  });
  it('never returns an empty name', () => {
    expect(archiveName({ floor: '', name: '???' })).toBe('capture-room.zip');
  });
});

describe('buildManifest', () => {
  const room = newRoom('project-1', 'Office', '1');
  room.measures[1].valueCm = 215;
  const shots: Shot[] = [
    {
      id: 's1',
      roomId: room.id,
      blob: new Blob(),
      width: 3000,
      height: 4000,
      takenAt: Date.UTC(2026, 11, 14, 19, 0),
      headingDeg: 12.5,
      pitchDeg: -3,
      spot: 1,
      sharpness: 41.23456,
      stepsSinceLast: 0,
      auto: true,
    },
  ];
  const manifest = buildManifest(room, shots, new Date(Date.UTC(2026, 11, 14, 20, 0)), 'test-device');

  it('records the format version and room', () => {
    expect(manifest.version).toBe(3); // no object chosen: still readable by older engines
    expect(manifest.room).toEqual({ id: room.id, name: 'Office', floor: '1', kind: 'room' });
    expect(manifest.capture).toEqual({ pattern: 'sphere', matcher: 'exhaustive', maskSky: false });
    expect(manifest.exportedAt).toBe('2026-12-14T20:00:00.000Z');
  });

  it('tells the engine how stairs were captured', () => {
    const stairs = newRoom('project-1', 'Stairs', '1-2', 'stairs');
    expect(buildManifest(stairs, [], new Date(0), 'd').capture).toEqual({
      pattern: 'path',
      matcher: 'sequential',
      maskSky: false,
    });
  });

  it('treats spaces saved before kinds existed as rooms', () => {
    const legacy = { ...room, kind: undefined };
    expect(buildManifest(legacy, [], new Date(0), 'd').room.kind).toBe('room');
  });

  it('marks typed measurements as MEASURED and empty ones as PENDING', () => {
    const byKey = Object.fromEntries(manifest.measures.map((m) => [m.key, m]));
    expect(byKey.width).toEqual({ key: 'width', required: true, valueCm: 215, status: 'MEASURED' });
    expect(byKey.length.status).toBe('PENDING');
    expect(byKey.length.valueCm).toBeNull();
  });

  it('lists every photo with its sensor data', () => {
    expect(manifest.shots).toEqual([
      {
        file: 'photos/001.jpg',
        takenAt: '2026-12-14T19:00:00.000Z',
        width: 3000,
        height: 4000,
        headingDeg: 12.5,
        pitchDeg: -3,
        spot: 1,
        sharpness: 41.235,
        stepsSinceLast: 0,
        auto: true,
        target: null,
        mask: null,
      },
    ]);
  });
});

describe('buildManifest for a scanned object', () => {
  it('tells the engine it is an object captured in rings, with its tape values', () => {
    const table = newObject('Dining table');
    table.measures[0].valueCm = 180;
    const manifest = buildManifest(table, [], new Date(0), 'test-device');
    expect(manifest.room).toMatchObject({ name: 'Dining table', floor: '', kind: 'object' });
    expect(manifest.capture).toEqual({ pattern: 'orbit', matcher: 'exhaustive', maskSky: false });
    expect(manifest.measures[0]).toEqual({ key: 'objectLength', required: true, valueCm: 180, status: 'MEASURED' });
  });
});

describe('buildManifest for an object chosen by tapping it', () => {
  it('records where the object is and its outline file', () => {
    const object = newObject('Side table');
    const base: Shot = {
      id: 'a',
      roomId: object.id,
      blob: new Blob(),
      width: 3000,
      height: 4000,
      takenAt: 0,
      headingDeg: 0,
      pitchDeg: -30,
      spot: 0,
      sharpness: 1,
      stepsSinceLast: 0,
      auto: true,
    };
    const shots: Shot[] = [
      { ...base, target: { x: 0.51234, y: 0.4, box: { x: 0.3, y: 0.25, w: 0.4, h: 0.3 } }, mask: new Blob() },
      { ...base, id: 'b' },
    ];
    const [chosen, plain] = buildManifest(object, shots, new Date(0), 'd').shots;
    expect(chosen.target).toEqual({ x: 0.512, y: 0.4, box: [0.3, 0.25, 0.4, 0.3] });
    expect(chosen.mask).toBe('masks/001.png');
    expect(buildManifest(object, shots, new Date(0), 'd').version).toBe(4);
    expect(plain.target).toBeNull();
    expect(plain.mask).toBeNull();
    expect(buildManifest(newObject('Mug', 0, 'hand'), [], new Date(0), 'd').capture.pattern).toBe('hand');
  });
});

describe('buildManifest on the scan mat', () => {
  it('writes where the mat placed each photo, for the engine to take the scale from', async () => {
    const { MAT_LAYOUTS, markerCorners, projectMat, cameraCenter } = await import('../src/mat');
    const { poseLookingAt } = await import('./synthetic-mat');
    const object = newObject('Sample block', 0, 'mat');
    const layout = MAT_LAYOUTS.letter;
    const poses = Array.from({ length: 6 }, (_, i) => poseLookingAt(i * 60, -40, 0.45, [0, 0, 0]));
    const shots: Shot[] = poses.map((pose, i) => ({
      id: `s${i}`,
      roomId: object.id,
      blob: new Blob(),
      width: 1600,
      height: 1200,
      takenAt: i,
      headingDeg: null,
      pitchDeg: null,
      spot: 0,
      sharpness: 1,
      stepsSinceLast: 0,
      auto: true,
      mat: layout.markers.map((m) => ({
        id: m.id,
        corners: markerCorners(layout, m).map((p) => {
          const [x, y] = projectMat(pose, 0.8, p)!;
          return [x * 1600 + 800, y * 1600 + 600] as [number, number];
        }),
      })),
    }));
    shots.push({ ...shots[0], id: 'blind', mat: [] });
    const manifest = buildManifest(object, shots, new Date(0), 'd');
    expect(manifest.capture.pattern).toBe('mat');
    poses.forEach((pose, i) => {
      const truth = cameraCenter(pose);
      manifest.shots[i].mat!.center.forEach((v, k) => expect(Math.abs(v - truth[k])).toBeLessThan(0.002));
    });
    expect(manifest.shots[6].mat).toBeNull();
    // Other captures carry no mat field at all.
    expect('mat' in buildManifest(newObject('Chair', 0), [shots[0]], new Date(0), 'd').shots[0]).toBe(false);
  });
});

describe('buildManifest with AR tracking', () => {
  it('writes where AR tracking put each camera, and null for a photo without it', () => {
    const object = newObject('Sample block', 0, 'ar');
    const base: Shot = {
      id: 's0',
      roomId: object.id,
      blob: new Blob(),
      width: 864,
      height: 1920,
      takenAt: 0,
      headingDeg: null,
      pitchDeg: null,
      spot: 0,
      sharpness: 1,
      stepsSinceLast: 0,
      auto: true,
    };
    const view = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.123456, 1.2, -0.4, 1];
    const manifest = buildManifest(
      object,
      [
        { ...base, ar: { view, projection: [] } },
        { ...base, id: 's1' },
      ],
      new Date(0),
      'd',
    );
    expect(manifest.capture.pattern).toBe('ar');
    expect(manifest.shots[0].ar).toEqual({ center: [0.1235, 1.2, -0.4] });
    expect(manifest.shots[1].ar).toBeNull();
    expect('ar' in manifest.shots[0] && !('mat' in manifest.shots[0])).toBe(true);
  });
});

describe('buildManifest v5: full cameras', () => {
  const base: Shot = {
    id: 's0',
    roomId: 'o',
    blob: new Blob(),
    width: 864,
    height: 1920,
    takenAt: 0,
    headingDeg: null,
    pitchDeg: null,
    spot: 0,
    sharpness: 1,
    stepsSinceLast: 0,
    auto: true,
  };
  const projection = [1.8, 0, 0, 0, 0, 0.81, 0, 0, 0, 0, -1, -1, 0, 0, -0.02, 0];
  const view = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.2, 1.2, 0.5, 1];

  it('writes each AR photo camera: pose and lens, and where the photo came from', () => {
    const object = newObject('Sample block', 0, 'ar');
    const manifest = buildManifest(
      object,
      [
        { ...base, ar: { view, projection }, source: 'ar' },
        { ...base, id: 's1', source: 'ar' },
      ],
      new Date(0),
      'd',
    );
    expect(manifest.version).toBe(MANIFEST_VERSION);
    expect(MANIFEST_VERSION).toBe(5);
    // Camera looking along −Z (AR) is OpenCV x right, y down, z forward: rows (1,0,0), (0,−1,0), (0,0,−1).
    expect(manifest.shots[0].camera).toEqual({
      source: 'ar',
      rotation: [1, 0, 0, 0, -1, 0, 0, 0, -1],
      center: [0.2, 1.2, 0.5],
      fx: 777.6,
      fy: 777.6,
      cx: 432,
      cy: 960,
    });
    expect(manifest.shots[0].source).toBe('ar');
    expect(manifest.shots[1].camera).toBeNull();
  });

  it('records the photo source in any capture, and stays v3 or v4 when there is nothing new', () => {
    const room = newRoom('project-1', 'Office', '1');
    const withSource = buildManifest(room, [{ ...base, source: 'video' }], new Date(0), 'd');
    expect(withSource.version).toBe(5);
    expect(withSource.shots[0].source).toBe('video');
    expect('camera' in withSource.shots[0]).toBe(false);
    expect(buildManifest(room, [base], new Date(0), 'd').version).toBe(3);
  });
});

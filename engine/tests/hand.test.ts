// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Mask } from '../../src/hull';
import { decodeMaskPng, encodeMaskPng } from '../../src/png';
import type { CameraPose } from '../src/colmap';
import { parseManifest, type Capture } from '../src/manifest';
import type { Vec3 } from '../src/math';
import { analyzeHandObject } from '../src/object-analysis';
import { planSteps, usesMasks, workspace } from '../src/pipeline';
import { firstTurn, keepPoints, writeColmapMasks } from '../src/process';
import { random } from './helpers';

const capture = (over: Partial<Capture> = {}): Capture => ({
  version: 4,
  roomId: 'o1',
  roomName: 'Mug',
  floor: '',
  kind: 'object',
  matcher: 'exhaustive',
  pattern: 'hand',
  measures: [{ key: 'objectLength', valueCm: 12 }],
  photos: [
    { file: 'photos/001.jpg', width: 8, height: 6, spot: 0, mask: 'masks/001.png' },
    { file: 'photos/002.jpg', width: 8, height: 6, spot: 1, mask: 'masks/002.png' },
    { file: 'photos/003.jpg', width: 8, height: 6, spot: 0, mask: null },
  ],
  ...over,
});

describe('an object turned in the hand', () => {
  it("reads the capture pattern and each photo's turn", () => {
    const c = parseManifest({
      version: 4,
      app: 'room-scanner',
      room: { id: 'o1', kind: 'object' },
      capture: { pattern: 'hand', matcher: 'exhaustive' },
      shots: [
        { file: 'photos/001.jpg', spot: 2 },
        { file: 'photos/002.jpg', spot: -1 },
      ],
    });
    expect(c.pattern).toBe('hand');
    expect(c.photos.map((p) => p.spot)).toEqual([2, 0]);
    expect(
      parseManifest({ version: 2, app: 'room-scanner', room: { id: 'r' }, shots: [{ file: 'photos/a.jpg' }] }).pattern,
    ).toBe('sphere');
  });

  it('extracts features from the object only', () => {
    const ws = workspace('/jobs/1');
    const features = planSteps(capture(), ws, false)[0];
    expect(features.args.join(' ')).toContain(`--ImageReader.mask_path ${ws.masks}`);
    expect(usesMasks(capture({ pattern: 'orbit' }))).toBe(false);
    expect(planSteps(capture({ pattern: 'orbit' }), ws, false)[0].args).not.toContain('--ImageReader.mask_path');
  });

  it('keeps the whole cloud of a space, and crops an object to where the cameras look', () => {
    const ws = workspace('/jobs/1');
    const densify = (c: Capture) =>
      planSteps(c, ws, false)
        .find((s) => s.id === 'densify')!
        .args.join(' ');
    expect(densify(capture())).not.toContain('--estimate-roi');
    expect(
      densify(capture({ kind: 'room', pattern: 'walk', photos: capture().photos.map((p) => ({ ...p, mask: null })) })),
    ).toContain('--estimate-roi 0 --crop-to-roi 0');
  });

  it("writes COLMAP masks at each photo's size, named after it", async () => {
    const small: Mask = { width: 4, height: 3, data: Uint8Array.from([0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]) };
    const masks = new Map([
      ['001.jpg', encodeMaskPng(small)],
      ['002.jpg', new Uint8Array([1, 2])], // unreadable: skipped
    ]);
    const files = new Map<string, Uint8Array>();
    const written = await writeColmapMasks(capture(), masks, async (name, png) => void files.set(name, png));
    expect(written).toBe(1);
    expect([...files.keys()]).toEqual(['001.jpg.png']);
    const full = decodeMaskPng(files.get('001.jpg.png')!);
    expect([full.width, full.height]).toEqual([8, 6]);
    expect(full.data[2]).toBe(1);
    expect(full.data[0]).toBe(0);
  });

  it('takes the cameras of the first turn, and keeps the points asked for', () => {
    const cam = (name: string) => ({ name }) as CameraPose;
    expect(firstTurn(capture(), [cam('001.jpg'), cam('002.jpg'), cam('003.jpg')]).map((c) => c.name)).toEqual([
      '001.jpg',
      '003.jpg',
    ]);
    expect(Array.from(keepPoints(Float32Array.from([1, 2, 3, -1, 0, 0]), (p) => p[0] > 0))).toEqual([1, 2, 3]);
  });

  it('measures the object from its own points, in any frame, standing on its lowest point', () => {
    // A 12 × 8 × 10 cm box seen by cameras circling it (as seen from the object), tilted and scaled.
    const rnd = random(5);
    const u = (a: number, b: number) => a + (b - a) * rnd();
    const pts: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const face = i % 3;
      const p: Vec3 = [u(-0.06, 0.06), u(0, 0.1), u(-0.04, 0.04)];
      if (face === 0) p[0] = rnd() < 0.5 ? -0.06 : 0.06;
      if (face === 1) p[1] = rnd() < 0.5 ? 0 : 0.1;
      if (face === 2) p[2] = rnd() < 0.5 ? -0.04 : 0.04;
      pts.push(...p);
    }
    const tilt = 0.4;
    const move = (p: Vec3): Vec3 => [
      (p[0] * Math.cos(tilt) - p[1] * Math.sin(tilt)) * 3 + 1,
      (p[0] * Math.sin(tilt) + p[1] * Math.cos(tilt)) * 3 - 2,
      p[2] * 3 + 0.5,
    ];
    const points = new Float32Array(pts.length);
    for (let i = 0; i < pts.length; i += 3) points.set(move([pts[i], pts[i + 1], pts[i + 2]]), i);
    const rotate = (v: Vec3): Vec3 => {
      const a = move(v);
      const o = move([0, 0, 0]);
      return [a[0] - o[0], a[1] - o[1], a[2] - o[2]];
    };
    const cameras: CameraPose[] = Array.from({ length: 16 }, (_, k) => {
      const a = (k / 16) * Math.PI * 2;
      const center: Vec3 = [0.3 * Math.sin(a), 0.12, 0.3 * Math.cos(a)];
      const f: Vec3 = [-Math.sin(a), 0, -Math.cos(a)];
      const right: Vec3 = [-f[2], 0, f[0]];
      return {
        imageId: k,
        cameraId: 1,
        name: `${k}.jpg`,
        center: move(center),
        forward: rotate(f),
        right: rotate(right),
        down: rotate([0, -1, 0]),
      };
    });
    const result = analyzeHandObject({
      points,
      cameras,
      measures: [{ key: 'objectLength', valueCm: 12 }],
      uprightCameras: [],
    });
    expect(result.warnings).toEqual([]);
    expect(result.dimensions.length).toEqual({ valueCm: 12, status: 'MEASURED' });
    expect(Math.abs(result.dimensions.width.valueCm! - 8)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(result.dimensions.height.valueCm! - 10)).toBeLessThanOrEqual(0.5);
    expect(result.crop!.minY).toBeLessThan(0); // nothing under it to cut away
  });

  it('says so when no point of the object is left', () => {
    const cameras = [{ right: [1, 0, 0], down: [0, -1, 0] } as CameraPose];
    const none = analyzeHandObject({ points: new Float32Array(), cameras, measures: [], uprightCameras: [] });
    expect(none.warnings).toEqual(['objectNotFound', 'noScale']);
  });
});

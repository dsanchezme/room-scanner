// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseImagesTxt } from '../src/colmap';
import { alignmentReferences, knownModel } from '../src/known-model';
import { parseManifest, type Capture } from '../src/manifest';
import { alignmentMaxError, placementOf, planSteps, workspace } from '../src/pipeline';
import type { PhotoCamera } from '../../src/photo-camera';

/** A camera at `center` looking at the origin from the side (Y up), lens of a 864 × 1920 AR image. */
function cameraAt(center: [number, number, number], fx = 777): PhotoCamera {
  const f = center.map((v) => -v);
  const n = Math.hypot(...f);
  const forward = f.map((v) => v / n);
  // right = forward × up(0,1,0), down = forward × right
  const right = [-forward[2], 0, forward[0]];
  const rn = Math.hypot(...right);
  const r = right.map((v) => v / rn);
  const down = [
    forward[1] * r[2] - forward[2] * r[1],
    forward[2] * r[0] - forward[0] * r[2],
    forward[0] * r[1] - forward[1] * r[0],
  ];
  return {
    source: 'ar',
    rotation: [...r, ...down, ...forward] as PhotoCamera['rotation'],
    center,
    fx,
    fy: fx,
    cx: 432,
    cy: 960,
  };
}

const ring = (n: number, known = n): Capture['photos'] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return {
      file: `photos/${String(i + 1).padStart(3, '0')}.jpg`,
      width: 864,
      height: 1920,
      camera: i < known ? cameraAt([0.5 * Math.sin(a), 0.3, 0.5 * Math.cos(a)]) : null,
    };
  });

const capture = (photos: Capture['photos'], pattern = 'ar'): Capture => ({
  version: 5,
  roomId: 'o1',
  roomName: 'Sample block',
  floor: '',
  kind: 'object',
  matcher: 'exhaustive',
  pattern,
  measures: [],
  photos,
});
const ws = workspace('/jobs/1');
const ids = (c: Capture) => new Map(c.photos.map((p, i) => [p.file.slice(7), 100 - i])); // any order COLMAP chose
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('placementOf', () => {
  it('triangulates from known poses when (nearly) every photo has one and they share a lens', () => {
    expect(placementOf(capture(ring(20)))).toMatchObject({ knownPoses: true, align: true, lens: { fx: 777 } });
    expect(placementOf(capture(ring(20, 16))).knownPoses).toBe(true);
  });

  it('lets COLMAP place the photos, then aligns, when too few poses are known', () => {
    expect(placementOf(capture(ring(20, 10)))).toMatchObject({ knownPoses: false, align: true });
  });

  it('places as before without known cameras, or for an object turned in the hand', () => {
    expect(placementOf(capture(ring(20, 2)))).toEqual({ lens: null, knownPoses: false, align: false });
    expect(placementOf(capture(ring(20), 'hand'))).toEqual({ lens: null, knownPoses: false, align: false });
  });
});

describe('planSteps with known cameras', () => {
  it('gives COLMAP the pinhole lens, triangulates, adjusts and aligns instead of searching', () => {
    const steps = planSteps(capture(ring(20)), ws, false);
    expect(steps.map((s) => s.id).slice(0, 6)).toEqual([
      'features',
      'matches',
      'triangulate',
      'adjust',
      'align',
      'undistort',
    ]);
    const features = steps[0].args;
    expect(argAfter(features, '--ImageReader.camera_model')).toBe('PINHOLE');
    expect(argAfter(features, '--ImageReader.camera_params')).toBe('777,777,432,960');
    expect(argAfter(features, '--ImageReader.single_camera')).toBe('1');
    const adjust = steps[3].args;
    expect(argAfter(adjust, '--BundleAdjustment.refine_focal_length')).toBe('0');
    const align = steps.find((s) => s.id === 'align')!;
    expect(align.optional).toBe(true);
    expect(argAfter(align.args, '--ref_images_path')).toBe(ws.references);
    expect(argAfter(align.args, '--ref_is_gps')).toBe('0');
  });

  it('starts COLMAP from the known lens when it must still search for the photos', () => {
    const steps = planSteps(capture(ring(20, 10)), ws, false);
    expect(steps.map((s) => s.id).slice(0, 4)).toEqual(['features', 'matches', 'mapper', 'align']);
    expect(argAfter(steps[0].args, '--ImageReader.camera_model')).toBe('SIMPLE_RADIAL');
    expect(argAfter(steps[0].args, '--ImageReader.camera_params')).toBe('777,432,960,0');
  });

  it('masks the dense step only for an object turned in the hand', () => {
    const dense = (c: Capture) => planSteps(c, ws, false).find((s) => s.id === 'densify')!.args;
    expect(dense(capture(ring(20), 'hand'))).toContain('--mask-path');
    expect(argAfter(dense(capture(ring(20), 'hand')), '--ignore-mask-label')).toBe('0');
    expect(dense(capture(ring(20)))).not.toContain('--mask-path');
  });
});

describe('alignmentMaxError', () => {
  it('is 5 % of the camera spread, between 2 and 50 cm', () => {
    expect(
      alignmentMaxError([
        [0, 0, 0],
        [1, 0, 0],
      ]),
    ).toBe(0.05);
    expect(
      alignmentMaxError([
        [0, 0, 0],
        [0.1, 0, 0],
      ]),
    ).toBe(0.02);
    expect(
      alignmentMaxError([
        [0, 0, 0],
        [30, 0, 0],
      ]),
    ).toBe(0.5);
  });
});

describe('knownModel', () => {
  it('writes every known pose under the id COLMAP gave the photo, and COLMAP reads it back', () => {
    const c = capture(ring(12, 10));
    const lens = placementOf(c).lens!;
    const model = knownModel(c, lens, ids(c));
    expect(model.cameras).toContain('1 PINHOLE 864 1920 777 777 432 960');
    const poses = parseImagesTxt(model.images);
    expect(poses).toHaveLength(10);
    for (const pose of poses) {
      const photo = c.photos.find((p) => p.file === `photos/${pose.name}`)!;
      expect(pose.imageId).toBe(ids(c).get(pose.name));
      expect(pose.cameraId).toBe(1);
      pose.center.forEach((v, i) => expect(v).toBeCloseTo(photo.camera!.center[i], 6));
      pose.forward.forEach((v, i) => expect(v).toBeCloseTo(photo.camera!.rotation[6 + i], 6));
    }
    expect(model.points.trim().startsWith('#')).toBe(true);
  });

  it('leaves out a photo COLMAP did not read', () => {
    const c = capture(ring(5));
    const some = new Map([...ids(c)].slice(0, 3));
    expect(parseImagesTxt(knownModel(c, placementOf(c).lens!, some).images)).toHaveLength(3);
  });
});

describe('alignmentReferences', () => {
  it('lists each known camera center by photo name', () => {
    const c = capture(ring(4, 2));
    const lines = alignmentReferences(c).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`001.jpg ${c.photos[0].camera!.center.join(' ')}`);
  });
});

describe('parseManifest v5', () => {
  const shot = (camera: unknown, source?: unknown) => ({
    file: 'photos/001.jpg',
    width: 864,
    height: 1920,
    camera,
    source,
  });
  const read = (...shots: unknown[]) =>
    parseManifest({
      version: 5,
      app: 'room-scanner',
      room: { id: 'o1', kind: 'object' },
      capture: { pattern: 'ar', matcher: 'exhaustive' },
      shots: shots.map((s, i) => ({ ...(s as object), file: `photos/${i + 1}.jpg` })),
    }).photos;

  it('reads sound cameras and photo sources', () => {
    const cam = cameraAt([0.3, 0.2, 0.4]);
    const [photo] = read(shot(cam, 'ar'));
    expect(photo.camera).toEqual(cam);
    expect(photo.source).toBe('ar');
  });

  it('drops cameras and sources that do not add up, and keeps the photo', () => {
    const photos = read(
      shot({ ...cameraAt([0.3, 0.2, 0.4]), rotation: [1, 0, 0, 0, 1, 0, 0, 0, 2] }, 'scanner'),
      shot({ ...cameraAt([0.3, 0.2, 0.4]), cx: -5 }),
      shot('camera'),
    );
    expect(photos.map((p) => [p.camera, p.source])).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
  });

  it('still reads v4 captures', () => {
    expect(
      parseManifest({ version: 4, app: 'room-scanner', room: { id: 'o' }, shots: [{ file: 'photos/1.jpg' }] }).photos[0]
        .camera,
    ).toBeNull();
  });
});

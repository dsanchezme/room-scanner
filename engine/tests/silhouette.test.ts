// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Mask } from '../../src/hull';
import { encodeMaskPng } from '../../src/png';
import type { CameraPose } from '../src/colmap';
import type { Capture } from '../src/manifest';
import { analyzeObject } from '../src/object-analysis';
import { chosenObject } from '../src/process';
import {
  parseCamerasTxt,
  projectToPhoto,
  SilhouetteFilter,
  targetDirection,
  type Intrinsics,
  type SilhouetteView,
} from '../src/silhouette';
import type { Vec3 } from '../src/math';
import { syntheticObjectScene } from './helpers';

const CAM: Intrinsics = { width: 400, height: 300, fx: 320, fy: 320, cx: 200, cy: 150, k1: -0.05, k2: 0 };

/** A camera at `center` looking at `at`, upright (image down is world −Y, roughly). */
function lookAt(center: Vec3, at: Vec3, name = 'a.jpg'): CameraPose {
  const d: Vec3 = [at[0] - center[0], at[1] - center[1], at[2] - center[2]];
  const n = Math.hypot(...d);
  const forward: Vec3 = [d[0] / n, d[1] / n, d[2] / n];
  const h = Math.hypot(forward[0], forward[2]);
  const right: Vec3 = [-forward[2] / h, 0, forward[0] / h];
  const down: Vec3 = [
    forward[1] * right[2] - forward[2] * right[1],
    forward[2] * right[0] - forward[0] * right[2],
    forward[0] * right[1] - forward[1] * right[0],
  ];
  return { imageId: 1, cameraId: 1, name, center, right, down, forward };
}

/** The outline of a sphere of `radius` around `at`, as each camera sees it. */
function sphereMask(pose: CameraPose, at: Vec3, radius: number, size = { width: 100, height: 75 }): Mask {
  const data = new Uint8Array(size.width * size.height);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const dir = targetDirection(pose, CAM, { x: (x + 0.5) / size.width, y: (y + 0.5) / size.height });
      const oc: Vec3 = [at[0] - pose.center[0], at[1] - pose.center[1], at[2] - pose.center[2]];
      const along = oc[0] * dir[0] + oc[1] * dir[1] + oc[2] * dir[2];
      const miss = Math.hypot(oc[0] - dir[0] * along, oc[1] - dir[1] * along, oc[2] - dir[2] * along);
      if (along > 0 && miss <= radius) data[y * size.width + x] = 1;
    }
  }
  return { ...size, data };
}

describe('parseCamerasTxt', () => {
  it('reads the camera models the engine meets, and skips others', () => {
    const cams = parseCamerasTxt(
      [
        '# Camera list with one line of data per camera:',
        '1 SIMPLE_RADIAL 3000 4000 3100.5 1500 2000 -0.02',
        '2 PINHOLE 640 480 500 510 320 240',
        '3 OPENCV_FISHEYE 640 480 1 2 3 4 5 6 7 8',
        '4 SIMPLE_RADIAL 3000 4000 nope 1500 2000 0',
      ].join('\n'),
    );
    expect([...cams.keys()]).toEqual([1, 2]);
    expect(cams.get(1)).toEqual({
      width: 3000,
      height: 4000,
      fx: 3100.5,
      fy: 3100.5,
      cx: 1500,
      cy: 2000,
      k1: -0.02,
      k2: 0,
    });
    expect(cams.get(2)).toMatchObject({ fx: 500, fy: 510, k1: 0 });
  });
});

describe('projection', () => {
  const pose = lookAt([0, 1, 3], [0, 0.5, 0]);

  it('puts the point the camera looks at in the middle of the photo', () => {
    const at = projectToPhoto(pose, { ...CAM, k1: 0 }, [0, 0.5, 0])!;
    expect(at.x).toBeCloseTo(0.5);
    expect(at.y).toBeCloseTo(0.5);
    expect(projectToPhoto(pose, CAM, [0, 1, 6])).toBeNull(); // behind it
  });

  it('turns a point of the photo back into the ray it came from, lens distortion included', () => {
    const world: Vec3 = [0.4, 0.2, -0.3];
    const at = projectToPhoto(pose, CAM, world)!;
    const dir = targetDirection(pose, CAM, at);
    const d: Vec3 = [world[0] - pose.center[0], world[1] - pose.center[1], world[2] - pose.center[2]];
    const n = Math.hypot(...d);
    expect(dir[0]).toBeCloseTo(d[0] / n, 4);
    expect(dir[1]).toBeCloseTo(d[1] / n, 4);
    expect(dir[2]).toBeCloseTo(d[2] / n, 4);
  });
});

describe('SilhouetteFilter', () => {
  const object: Vec3 = [0, 0.5, 0];
  const views: SilhouetteView[] = [0, 90, 180, 270].map((deg) => {
    const a = (deg * Math.PI) / 180;
    const pose = lookAt([2 * Math.sin(a), 1.2, 2 * Math.cos(a)], object);
    return { pose, cam: CAM, mask: sphereMask(pose, object, 0.3) };
  });
  const filter = new SilhouetteFilter(views);

  it('keeps points of the chosen object', () => {
    expect(filter.keeps(object)).toBe(true);
    expect(filter.keeps([0.2, 0.5, 0])).toBe(true);
  });

  it('drops a neighbour that the photos saw outside the outline', () => {
    expect(filter.vote([0.7, 0.5, 0]).seen).toBe(4);
    expect(filter.keeps([0.7, 0.5, 0])).toBe(false);
  });

  it('keeps points too few photos saw to judge', () => {
    expect(new SilhouetteFilter(views.slice(0, 2)).keeps([0.7, 0.5, 0])).toBe(true);
  });
});

describe('the chosen object in the reconstruction', () => {
  const scene = syntheticObjectScene();
  const chair: Vec3 = [1.15, 0.45, 0.1];

  it('measures the object the user chose, even when the photos center another one', () => {
    // The photos look at the table, but the user tapped the chair next to it.
    const targets = scene.cameras.map((c) => {
      const d: Vec3 = [chair[0] - c.center[0], chair[1] - c.center[1], chair[2] - c.center[2]];
      const n = Math.hypot(...d);
      return [d[0] / n, d[1] / n, d[2] / n] as Vec3;
    });
    const result = analyzeObject({ points: scene.points, cameras: scene.cameras, measures: [], targets });
    const crop = result.crop!;
    expect(crop.maxY - crop.minY).toBeGreaterThan(0.85); // the chair (0.9 m), not the table (0.75 m)
    expect(crop.halfX * 2).toBeLessThan(0.6); // 0.4 m wide, not the table's 1.6 m
  });

  it("gathers each placed photo's direction to the object and its outline", () => {
    const poses = [lookAt([0, 1.2, 2], [0, 0.5, 0], '001.jpg'), lookAt([2, 1.2, 0], [0, 0.5, 0], '002.jpg')];
    const capture = {
      photos: [
        { file: 'photos/001.jpg', width: 400, height: 300, target: { x: 0.5, y: 0.5 }, mask: 'masks/001.png' },
        { file: 'photos/002.jpg', width: 400, height: 300, target: null, mask: 'masks/002.png' },
      ],
    } as Capture;
    const mask = sphereMask(poses[0], [0, 0.5, 0], 0.3);
    const masks = new Map([
      ['001.jpg', encodeMaskPng(mask)],
      ['002.jpg', new Uint8Array([1, 2, 3])], // unreadable: that photo does not vote
    ]);
    const { targets, views } = chosenObject(capture, poses, masks, '1 PINHOLE 400 300 320 320 200 150');
    expect(targets[0]![2]).toBeCloseTo(poses[0].forward[2]);
    expect(targets[1]).toBeNull();
    expect(views).toHaveLength(1);
    expect(views[0].mask).toEqual(mask);
  });
});

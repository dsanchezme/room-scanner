import { describe, expect, it } from 'vitest';
import { arCamera, arPhotoCamera, projectPoint, type ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import { matCamera, type MatPose } from '../src/mat';
import {
  parsePhotoCamera,
  photoCamera,
  quaternionOf,
  sharedLens,
  translationOf,
  type PhotoCamera,
} from '../src/photo-camera';

/** Applies a photo camera to a world point: pixel coordinates, OpenCV style. */
function project(cam: PhotoCamera, p: Vec3): [number, number] {
  const r = cam.rotation;
  const d = [p[0] - cam.center[0], p[1] - cam.center[1], p[2] - cam.center[2]];
  const [x, y, z] = [0, 1, 2].map((i) => r[i * 3] * d[0] + r[i * 3 + 1] * d[1] + r[i * 3 + 2] * d[2]);
  return [cam.fx * (x / z) + cam.cx, cam.fy * (y / z) + cam.cy];
}

/** Rotation matrix of a unit quaternion [w, x, y, z], row-major. */
function fromQuaternion([w, x, y, z]: number[]): number[] {
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - z * w),
    2 * (x * z + y * w),
    2 * (x * y + z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z - x * w),
    2 * (x * z - y * w),
    2 * (y * z + x * w),
    1 - 2 * (x * x + y * y),
  ];
}

/** An AR place: camera at `c` turned `yaw` about Y and tilted `pitch` down, with an off-center lens. */
function arPlace(c: Vec3, yawDeg: number, pitchDeg: number): ArPlace {
  const [a, b] = [(yawDeg * Math.PI) / 180, (pitchDeg * Math.PI) / 180];
  // Columns: camera right, up and back (+Z) in session space.
  const right: Vec3 = [Math.cos(a), 0, -Math.sin(a)];
  const back: Vec3 = [Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)];
  const up: Vec3 = [
    back[1] * right[2] - back[2] * right[1],
    back[2] * right[0] - back[0] * right[2],
    back[0] * right[1] - back[1] * right[0],
  ];
  return {
    view: [...right, 0, ...up, 0, ...back, 0, ...c, 1],
    projection: [1.8, 0, 0, 0, 0, 0.82, 0, 0, 0.02, -0.03, -1, -1, 0, 0, -0.02, 0],
  };
}

describe('arPhotoCamera', () => {
  const place = arPlace([0.3, 1.4, -0.2], 25, 30);
  const cam = arPhotoCamera(place, 864, 1920);

  it('keeps the center and gives each axis its own focal length', () => {
    expect(cam.source).toBe('ar');
    expect(cam.center).toEqual([0.3, 1.4, -0.2]);
    expect(cam.fx).toBeCloseTo((1.8 * 864) / 2, 2);
    expect(cam.fy).toBeCloseTo((0.82 * 1920) / 2, 2);
  });

  it('puts points where the AR projection does', () => {
    for (const p of [
      [0.5, 0.9, -1.2],
      [0, 0.7, -0.9],
      [0.8, 1.1, -1.5],
    ] as Vec3[]) {
      const ar = projectPoint(place, p);
      expect(ar).not.toBeNull();
      const [u, v] = project(cam, p);
      expect(u / 864).toBeCloseTo(ar!.x, 4);
      expect(v / 1920).toBeCloseTo(ar!.y, 4);
    }
  });

  it('matches the hull camera of the same place', () => {
    const hull = arCamera(place, 864, 1920);
    expect(cam.rotation.slice(6)).toEqual(hull.forward.map((v) => Math.round(v * 1e6) / 1e6));
  });
});

describe('photoCamera from the scan mat', () => {
  it('keeps the pose the mat solved, centered lens', () => {
    const r = [1, 0, 0, 0, 0, 1, 0, -1, 0] as MatPose['r']; // looking straight down at the sheet
    const pose: MatPose = { r, t: [0, 0, 0.5] };
    const cam = photoCamera('mat', matCamera(pose, 0.9, 3000, 4000));
    expect(cam.rotation).toEqual([...r]);
    expect(cam.center.map((v) => Math.round(v * 1e4) / 1e4)).toEqual([0, 0.5, 0]);
    expect([cam.fx, cam.fy, cam.cx, cam.cy]).toEqual([3600, 3600, 1500, 2000]);
    // The middle of the sheet is right below the camera: the middle of the photo.
    expect(project(cam, [0, 0, 0])).toEqual([1500, 2000]);
  });
});

describe('quaternionOf and translationOf', () => {
  it('give back the same rotation, for every branch of the conversion', () => {
    const cases: [Vec3, number, number][] = [
      [[0, 0, 0], 0, 0],
      [[1, 2, 3], 179, 0],
      [[0, 0, 0], 90, 89],
      [[0, 0, 0], -120, -60],
      [[0, 0, 0], 180, 180],
    ];
    for (const [c, yaw, pitch] of cases) {
      const cam = arPhotoCamera(arPlace(c, yaw, pitch), 100, 100);
      const q = quaternionOf(cam.rotation);
      expect(Math.hypot(...q)).toBeCloseTo(1, 9);
      expect(q[0]).toBeGreaterThanOrEqual(0);
      fromQuaternion(q).forEach((v, i) => expect(v).toBeCloseTo(cam.rotation[i], 5));
    }
  });

  it('t = −R · center, so the camera sits at its center', () => {
    const cam = arPhotoCamera(arPlace([1, 2, 3], 40, 10), 100, 100);
    const t = translationOf(cam);
    const r = cam.rotation;
    // center = −Rᵀ t
    const back = [0, 1, 2].map((j) => -(r[j] * t[0] + r[3 + j] * t[1] + r[6 + j] * t[2]));
    back.forEach((v, i) => expect(v).toBeCloseTo(cam.center[i], 5));
  });
});

describe('parsePhotoCamera', () => {
  const good = arPhotoCamera(arPlace([0.1, 1.2, 0.3], 10, 20), 864, 1920);

  it('reads back a sound camera', () => {
    expect(parsePhotoCamera(JSON.parse(JSON.stringify(good)), 864, 1920)).toEqual(good);
  });

  it.each([
    ['not an object', 'camera'],
    ['an unknown source', { ...good, source: 'gps' }],
    ['a short rotation', { ...good, rotation: good.rotation.slice(0, 8) }],
    ['a rotation that is not one', { ...good, rotation: [2, 0, 0, 0, 1, 0, 0, 0, 1] }],
    ['a mirror', { ...good, rotation: [-1, 0, 0, 0, 1, 0, 0, 0, 1] }],
    ['a text number', { ...good, center: [0, '1', 0] }],
    ['a far center', { ...good, center: [0, 0, 1e4] }],
    ['a zero focal length', { ...good, fx: 0 }],
    ['an absurd focal length', { ...good, fy: 1e9 }],
    ['a principal point outside the photo', { ...good, cx: 5000 }],
    ['NaN', { ...good, cy: Number.NaN }],
  ])('drops %s', (_, raw) => {
    expect(parsePhotoCamera(raw, 864, 1920)).toBeNull();
  });
});

describe('sharedLens', () => {
  const cam = (fx: number): PhotoCamera => ({ ...arPhotoCamera(arPlace([0, 1, 0], 0, 0), 864, 1920), fx });
  const photo = (camera: PhotoCamera | null, width = 864) => ({ width, height: 1920, camera });

  it('gives the median lens when every known lens agrees', () => {
    const lens = sharedLens([photo(cam(776)), photo(cam(778)), photo(cam(777)), photo(null)]);
    expect(lens).toMatchObject({ width: 864, height: 1920, fx: 777 });
  });

  it('is null when photos differ in size, lenses disagree, or nothing is known', () => {
    expect(sharedLens([photo(cam(777)), photo(null, 1080)])).toBeNull();
    expect(sharedLens([photo(cam(777)), photo(cam(820))])).toBeNull();
    expect(sharedLens([photo(null), photo(null)])).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import { cameraCenter, MAT_LAYOUTS, type MatPose } from '../src/mat';
import { buildArModel, PhoneProcessError, type ArShot } from '../src/phone-object';
import { resizeMask } from '../src/segment';
import { BUTTER, poseLookingAt, renderMatPhoto } from './synthetic-mat';

/**
 * A whole AR capture, as the phone processes it: photos rendered from the three rings with the
 * camera poses AR tracking would report, and the object's outline as a perfect segmentation would
 * give it. The session's space is offset and turned from the object, as it is on a real phone.
 */

const FOCAL = 0.78;
const W = 800;
const H = 600;
/** The session's origin is where the phone was when AR started, not at the object. */
const OFFSET = [0.7, -0.9, -1.3];

/** The AR place of a rendered photo: camera to session space, WebXR axes (+Y up, looking along −Z). */
function placeOf(pose: MatPose): ArPlace {
  const { r } = pose;
  const c = cameraCenter(pose);
  return {
    view: [
      r[0],
      r[1],
      r[2],
      0,
      -r[3],
      -r[4],
      -r[5],
      0,
      -r[6],
      -r[7],
      -r[8],
      0,
      c[0] + OFFSET[0],
      c[1] + OFFSET[1],
      c[2] + OFFSET[2],
      1,
    ],
    projection: [(2 * FOCAL * W) / W, 0, 0, 0, 0, (2 * FOCAL * W) / H, 0, 0, 0, 0, -1, -1, 0, 0, -0.02, 0],
  };
}

const capture = (photos: number) => ({ roomId: 'object-1', roomName: 'Sample block', floor: '', measures: [], photos });
const options = { generator: 'Room Scanner test', engineVersion: 'phone-test', now: new Date('2026-01-02T03:04:05Z') };

function shoot(): ArShot[] {
  const rings = [
    { pitch: -35, count: 16, distance: 0.4 },
    { pitch: -60, count: 8, distance: 0.38 },
    { pitch: -15, count: 8, distance: 0.45 },
  ];
  return rings.flatMap(({ pitch, count, distance }) =>
    Array.from({ length: count }, (_, i) => {
      const pose = poseLookingAt((i * 360) / count + 11, pitch, distance, [0, 0.03, 0]);
      const photo = renderMatPhoto(MAT_LAYOUTS.a4, pose, FOCAL, W, H, [BUTTER]);
      return {
        place: placeOf(pose),
        mask: resizeMask(photo.mask, 192, 144),
        image: { width: W, height: H, data: photo.data },
      };
    }),
  );
}

describe('buildArModel', () => {
  const shots = shoot();
  const target = {
    point: [0.02 + OFFSET[0], 0.06 + OFFSET[1], 0 + OFFSET[2]] as [number, number, number],
    floorY: OFFSET[1],
  };

  it('models a plain block in meters from the AR places, standing on the surface found under it', () => {
    const { result } = buildArModel(capture(shots.length), shots, target, options);
    expect(result.scale.sources).toEqual(['arTracking']);
    expect(result.scale.factor).toBe(1);
    const [, [x1, z0], [, z1]] = result.outline;
    expect(x1 * 2).toBeGreaterThan(0.116);
    expect(x1 * 2).toBeLessThan(0.128);
    expect(z1 - z0).toBeGreaterThan(0.056);
    expect(z1 - z0).toBeLessThan(0.066);
    expect(result.dimensions.height.valueCm).toBeGreaterThanOrEqual(6);
    expect(result.dimensions.height.valueCm).toBeLessThanOrEqual(7);
    expect(result.stats.registered).toBe(shots.length);
  }, 60_000);

  it('says so when too few photos were placed', () => {
    expect(() => buildArModel(capture(3), shots.slice(0, 3), target, options)).toThrow(PhoneProcessError);
  });
});

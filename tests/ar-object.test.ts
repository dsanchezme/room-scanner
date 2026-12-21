import { describe, expect, it } from 'vitest';
import { arCamera, type ArPlace } from '../src/ar';
import { alignViews, gridHalfSize, type Camera } from '../src/hull';
import { cameraCenter, MAT_LAYOUTS, type MatPose } from '../src/mat';
import { buildArModel, PhoneProcessError, type ArShot } from '../src/phone-object';
import { resizeMask } from '../src/segment';
import { BUTTER, poseLookingAt, renderMatPhoto, type SolidBox } from './synthetic-mat';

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

/**
 * AR tracking's wander over a capture (`t` from 0 to 1, photo `i`): a slow drift of up to `cm`
 * centimeters and `deg` degrees, plus a little jitter, as tracking drifts round a table.
 */
function drifted(place: ArPlace, t: number, i: number, cm: number, deg: number): ArPlace {
  const view = [...place.view];
  const wave = (f: number, phase: number) => Math.sin(2 * Math.PI * t * f + phase);
  const jitter = (k: number) => Math.sin(i * 12.9898 + k * 78.233) * 0.2;
  const off = [wave(0.9, 0.3) + jitter(1), wave(1.3, 1.1) + jitter(2), wave(0.7, 2) + jitter(3)].map(
    (v) => (v * cm) / 100,
  );
  const yaw = ((deg * Math.PI) / 180) * wave(1.1, 0.5);
  const tilt = ((deg * Math.PI) / 180) * wave(0.8, 1.7);
  const turn = ([x, y, z]: number[]) => {
    const [x1, z1] = [Math.cos(yaw) * x + Math.sin(yaw) * z, -Math.sin(yaw) * x + Math.cos(yaw) * z];
    return [x1, Math.cos(tilt) * y - Math.sin(tilt) * z1, Math.sin(tilt) * y + Math.cos(tilt) * z1];
  };
  for (const c of [0, 4, 8]) view.splice(c, 3, ...turn(view.slice(c, c + 3)));
  for (let k = 0; k < 3; k++) view[12 + k] += off[k];
  return { ...place, view };
}
const drift = (shots: readonly ArShot[], cm: number, deg: number) =>
  shots.map((s, i) => ({ ...s, place: drifted(s.place, i / shots.length, i, cm, deg) }));

/** A flat base with a thin post standing on one end: 12 × 6 × 2 cm, the post 1.5 × 1.6 × 7 cm. */
const POSTED: SolidBox[] = [
  { min: [-0.06, 0, -0.03], max: [0.06, 0.02, 0.03], color: [236, 214, 120] },
  { min: [0.035, 0.02, -0.008], max: [0.05, 0.09, 0.008], color: [90, 120, 200] },
];

function shoot(boxes: SolidBox[] = [BUTTER]): ArShot[] {
  const rings = [
    { pitch: -35, count: 16, distance: 0.4 },
    { pitch: -60, count: 8, distance: 0.38 },
    { pitch: -15, count: 8, distance: 0.45 },
  ];
  return rings.flatMap(({ pitch, count, distance }) =>
    Array.from({ length: count }, (_, i) => {
      const pose = poseLookingAt((i * 360) / count + 11, pitch, distance, [0, 0.03, 0]);
      const photo = renderMatPhoto(MAT_LAYOUTS.a4, pose, FOCAL, W, H, boxes);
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

  /** Length, width and height (centimeters) of a model. */
  const sizes = (shots: readonly ArShot[]) => {
    const { result } = buildArModel(capture(shots.length), shots, target, options);
    const [, [x1, z0], [, z1]] = result.outline;
    return [x1 * 200, (z1 - z0) * 100, result.dimensions.height.valueCm!];
  };

  it('lines up photos that AR tracking placed a little off, instead of cutting the object down', () => {
    // Without lining them up, 1.5 cm of wander gave 9.3 cm for 12, and 2.5 cm gave 7.3 cm.
    for (const [cm, deg] of [
      [1.5, 0.5],
      [2.5, 0.8],
    ]) {
      const [long, short, height] = sizes(drift(shots, cm, deg));
      expect(long).toBeGreaterThan(11.3);
      expect(long).toBeLessThan(13);
      expect(short).toBeGreaterThan(5.5);
      expect(short).toBeLessThan(6.8);
      expect(height).toBeGreaterThanOrEqual(6);
      expect(height).toBeLessThanOrEqual(7);
    }
  }, 120_000);

  it('keeps thin parts when tracking wanders', () => {
    // A 9 cm post on a base: without lining the photos up it came out 3.8 cm tall with 1.5 cm of
    // wander, and nothing was left with 4 cm.
    const posted = shoot(POSTED);
    for (const [cm, deg] of [
      [1.5, 0.5],
      [4, 1],
    ]) {
      const [long, , height] = sizes(drift(posted, cm, deg));
      expect(long).toBeGreaterThan(11);
      expect(height).toBeGreaterThanOrEqual(8.4);
      expect(height).toBeLessThanOrEqual(9.6);
    }
  }, 120_000);

  it('copes with a few photos whose tracking jumped', () => {
    const jumped = drift(shots, 1, 0.4).map((s, i) =>
      [5, 17, 26].includes(i)
        ? { ...s, place: { ...s.place, view: s.place.view.map((v, k) => (k === 12 ? v + 0.08 : v)) } }
        : s,
    );
    const [long, short, height] = sizes(jumped);
    expect(long).toBeGreaterThan(11.3);
    expect(long).toBeLessThan(13);
    expect(short).toBeGreaterThan(5.5);
    expect(height).toBeGreaterThanOrEqual(6);
  }, 120_000);

  it('says so when too few photos were placed', () => {
    expect(() => buildArModel(capture(3), shots.slice(0, 3), target, options)).toThrow(PhoneProcessError);
  });
});

describe('alignViews', () => {
  const shots = shoot();
  /** The cameras with the object at the origin, as `buildArModel` gives them. */
  const camerasOf = (list: readonly ArShot[]): Camera[] =>
    list.map((s) => {
      const cam = arCamera(s.place, s.mask.width, s.mask.height);
      const c = cam.center;
      return { ...cam, center: [c[0] - OFFSET[0], c[1] - OFFSET[1] - 0.03, c[2] - OFFSET[2]] };
    });
  const truth = camerasOf(shots);
  const half = gridHalfSize(shots, truth);

  it('moves cameras that were placed off back to where they were', () => {
    // Three cameras 2 cm off sideways; the rest exact.
    const off = new Map([
      [3, 0.02],
      [12, -0.02],
      [20, 0.02],
    ]);
    const cams = truth.map((cam, i) => {
      const by = off.get(i) ?? 0;
      return { ...cam, center: cam.center.map((v, k) => v + cam.right[k] * by) as Camera['center'] };
    });
    const { cams: aligned, moved, fit } = alignViews(shots, cams, half);
    const error = aligned.map((cam, i) => Math.hypot(...cam.center.map((v, k) => v - truth[i].center[k])));
    for (const i of off.keys()) {
      expect(error[i]).toBeLessThan(0.005);
      expect(moved[i]).toBeGreaterThan(0.015);
    }
    // The others stay about where they were, and the moved ones fit the hull as well as they do.
    expect(Math.max(...error.filter((_, i) => !off.has(i)))).toBeLessThan(0.004);
    const median = [...fit].sort((x, y) => x - y)[fit.length >> 1];
    for (const i of off.keys()) expect(fit[i]).toBeGreaterThan(median - 0.05);
  }, 60_000);

  it('leaves exact cameras where they are', () => {
    const { moved } = alignViews(shots, truth, half);
    expect(Math.max(...moved)).toBeLessThan(0.004);
  }, 60_000);
});

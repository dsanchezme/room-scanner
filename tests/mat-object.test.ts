import { describe, expect, it } from 'vitest';
import { MAT_LAYOUTS } from '../src/mat';
import { MatDetector } from '../src/mat-detect';
import { buildMatModel, PhoneProcessError, type MatShot } from '../src/phone-object';
import type { Mask } from '../src/hull';
import { resizeMask } from '../src/segment';
import { BUTTER, poseLookingAt, renderMatPhoto } from './synthetic-mat';

/**
 * A whole scan on the mat, as the phone processes it: photos rendered from the capture's three
 * rings, the mat's markers found in them by the real detector, the object's outline as a perfect
 * segmentation would give it. The object is the plain block that the in-hand scan cannot do.
 */

const FOCAL = 0.78;
const W = 800;
const H = 600;
const MASK_W = 192;
const MASK_H = 144;

const capture = (measures: { key: string; valueCm: number | null }[], photos: number) => ({
  roomId: 'object-1',
  roomName: 'Sample block',
  floor: '',
  measures,
  photos,
});
const options = { generator: 'Room Scanner test', engineVersion: 'phone-test', now: new Date('2026-01-02T03:04:05Z') };

/** The outline also took the sheet, as the outline tool does with a plain object on the white mat. */
const withSheet = (mask: Mask, sheet: Mask): Mask => ({
  ...mask,
  data: mask.data.map((v, i) => v | sheet.data[i]),
});

/** An outline that missed the top quarter of the object, as a poor segmentation does. */
function withoutTop(mask: Mask): Mask {
  let y0 = mask.height;
  let y1 = 0;
  mask.data.forEach((v, p) => {
    if (!v) return;
    const y = Math.floor(p / mask.width);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  });
  const cut = y0 + (y1 - y0) * 0.25;
  return { ...mask, data: mask.data.map((v, p) => (Math.floor(p / mask.width) < cut ? 0 : v)) };
}

function shoot(joined = false): MatShot[] {
  const detector = new MatDetector();
  const rings = [
    { pitch: -35, count: 16, distance: 0.42 },
    { pitch: -60, count: 8, distance: 0.38 },
    { pitch: -22, count: 8, distance: 0.45 },
  ];
  return rings.flatMap(({ pitch, count, distance }) =>
    Array.from({ length: count }, (_, i) => {
      const pose = poseLookingAt((i * 360) / count + 7, pitch, distance, [0, 0.03, 0]);
      const photo = renderMatPhoto(MAT_LAYOUTS.a4, pose, FOCAL, W, H, [BUTTER]);
      const sightings = detector.detect(photo);
      return {
        view: { width: W, height: H, sightings },
        mask: resizeMask(joined ? withSheet(photo.mask, photo.sheet) : photo.mask, MASK_W, MASK_H),
        image: { width: W, height: H, data: photo.data },
      };
    }),
  );
}

describe('buildMatModel', () => {
  const shots = shoot();

  it('models a plain block in meters, standing on the mat, with the mat as its scale', () => {
    const { result } = buildMatModel(capture([], shots.length), shots, options);
    expect(result.scale.status).toBe('ESTIMATED');
    expect(result.scale.factor).toBe(1);
    expect(result.scale.sources).toEqual(['scanMat']);
    // 12 × 6 × 6 cm. The outline gives the footprint to the millimeter; the top, seen only from
    // above, comes out a little high (a visual hull cannot see into a flat top).
    const [, [x1, z0], [, z1]] = result.outline;
    expect(x1 * 2).toBeGreaterThan(0.118);
    expect(x1 * 2).toBeLessThan(0.126);
    expect(z1 - z0).toBeGreaterThan(0.058);
    expect(z1 - z0).toBeLessThan(0.064);
    expect(result.dimensions.height.valueCm).toBeGreaterThanOrEqual(6);
    expect(result.dimensions.height.valueCm).toBeLessThanOrEqual(7);
    expect(result.dimensions.length.status).toBe('ESTIMATED');
    expect(result.stats.registered).toBe(shots.length);
    expect(result.warnings).not.toContain('noScale');
  }, 60_000);

  it('takes the mat back out of outlines that took the sheet with the object', () => {
    const joined = shoot(true);
    const { result } = buildMatModel(capture([], joined.length), joined, options);
    const [, [x1, z0], [, z1]] = result.outline;
    expect(x1 * 2).toBeGreaterThan(0.116);
    expect(x1 * 2).toBeLessThan(0.128);
    expect(z1 - z0).toBeGreaterThan(0.056);
    expect(z1 - z0).toBeLessThan(0.066);
    expect(result.dimensions.height.valueCm).toBeGreaterThanOrEqual(6);
    expect(result.dimensions.height.valueCm).toBeLessThanOrEqual(7.5);
  }, 90_000);

  it('leaves out outlines that missed part of the object instead of cutting it', () => {
    const poor = shots.map((s, i) => (i % 6 === 0 ? { ...s, mask: withoutTop(s.mask) } : s));
    const { result } = buildMatModel(capture([], poor.length), poor, options);
    const [, [x1, z0], [, z1]] = result.outline;
    expect(x1 * 2).toBeGreaterThan(0.118);
    expect(x1 * 2).toBeLessThan(0.128);
    expect(z1 - z0).toBeGreaterThan(0.058);
    expect(z1 - z0).toBeLessThan(0.066);
    expect(result.dimensions.height.valueCm).toBeGreaterThanOrEqual(6);
    expect(result.dimensions.height.valueCm).toBeLessThanOrEqual(7);
  }, 60_000);

  it('checks the mat against the tape: a mat printed too small shows as disagreeing', () => {
    const { result } = buildMatModel(capture([{ key: 'objectLength', valueCm: 13 }], shots.length), shots, options);
    expect(result.dimensions.length).toEqual({ valueCm: 13, status: 'MEASURED' });
    expect(result.scale.sources).toEqual(['scanMat', 'objectLength']);
    expect(result.scale.spread).toBeGreaterThan(0.03);
  }, 60_000);

  it('says the mat was not seen when the photos do not show it', () => {
    const blind = shots.map((s) => ({ ...s, view: { ...s.view, sightings: [] } }));
    expect(() => buildMatModel(capture([], blind.length), blind, options)).toThrow(PhoneProcessError);
    try {
      buildMatModel(capture([], blind.length), blind, options);
    } catch (error) {
      expect((error as PhoneProcessError).code).toBe('noMat');
    }
  });
});

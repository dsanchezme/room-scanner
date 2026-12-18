import { describe, expect, it } from 'vitest';
import type { Mask } from '../src/hull';
import { matCamera, MAT_LAYOUTS } from '../src/mat';
import { paperColor, paperPoints, trimMat } from '../src/mat-mask';
import { maskShare } from '../src/segment';
import { BUTTER, poseLookingAt, renderMatPhoto, type SolidBox } from './synthetic-mat';

const layout = MAT_LAYOUTS.a4;
const FOCAL = 0.78;
const W = 400;
const H = 300;
const pose = poseLookingAt(30, -40, 0.42, [0, 0.03, 0]);
const cam = matCamera(pose, FOCAL, W, H);
const union = (a: Mask, b: Mask): Mask => ({ ...a, data: a.data.map((v, i) => v | b.data[i]) });
const overlap = (a: Mask, b: Mask) => {
  let both = 0;
  let either = 0;
  a.data.forEach((v, i) => {
    both += v & b.data[i];
    either += v | b.data[i];
  });
  return both / either;
};

describe('paperPoints', () => {
  it('stays on the blank border, outside every marker', () => {
    const points = paperPoints(layout);
    expect(points.length).toBeGreaterThan(80);
    for (const [u, v] of points) {
      expect(u).toBeGreaterThan(0);
      expect(v).toBeGreaterThan(0);
      expect(u).toBeLessThan(layout.width);
      expect(v).toBeLessThan(layout.height);
      const inMarker = layout.markers.some(
        (m) => u >= m.u && u <= m.u + layout.marker && v >= m.v && v <= m.v + layout.marker,
      );
      expect(inMarker).toBe(false);
    }
  });
});

describe('trimMat', () => {
  const photo = renderMatPhoto(layout, pose, FOCAL, W, H, [BUTTER]);

  it('reads the paper color from the sheet border', () => {
    expect(paperColor(photo, cam, layout)).toEqual([235, 235, 235]);
  });

  it('takes the sheet and its markers out of an outline that took them with the object', () => {
    const joined = union(photo.mask, photo.sheet);
    expect(maskShare(joined)).toBeGreaterThan(maskShare(photo.mask) * 3);
    const trimmed = trimMat(joined, photo, cam, layout);
    expect(overlap(trimmed, photo.mask)).toBeGreaterThan(0.95);
  });

  it('leaves a good outline alone, even where the object hides the paper behind it', () => {
    expect(overlap(trimMat(photo.mask, photo, cam, layout), photo.mask)).toBeGreaterThan(0.99);
  });

  it('fills a glint on the object, which looks like paper', () => {
    const glinty = { ...photo, data: new Uint8ClampedArray(photo.data) };
    let cx = 0;
    let cy = 0;
    let n = 0;
    photo.mask.data.forEach((v, i) => {
      if (!v) return;
      cx += i % W;
      cy += Math.floor(i / W);
      n++;
    });
    cx = Math.round(cx / n);
    cy = Math.round(cy / n);
    for (let y = cy - 3; y <= cy + 3; y++) {
      for (let x = cx - 3; x <= cx + 3; x++) glinty.data.set([235, 235, 235], (y * W + x) * 4);
    }
    const trimmed = trimMat(union(photo.mask, photo.sheet), glinty, cam, layout);
    expect(trimmed.data[cy * W + cx]).toBe(1);
    expect(overlap(trimmed, photo.mask)).toBeGreaterThan(0.95);
  });

  it('keeps a white object whole rather than erase it', () => {
    const white: SolidBox = { ...BUTTER, color: [235, 235, 235] };
    const shot = renderMatPhoto(layout, pose, FOCAL, W, H, [white]);
    expect(trimMat(shot.mask, shot, cam, layout)).toBe(shot.mask);
  });

  it('leaves the outline alone when the paper is out of view', () => {
    const away = matCamera(poseLookingAt(30, 10, 0.42, [0, 0.5, 0]), FOCAL, W, H);
    expect(trimMat(photo.mask, photo, away, layout)).toBe(photo.mask);
  });
});

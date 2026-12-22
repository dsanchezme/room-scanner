import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import {
  depthFrom,
  fitDisparity,
  hitInPhoto,
  modelInput,
  photoMark,
  PHOTO_DEPTH,
  PHOTO_MARKS_ASKED,
  photoTestStep,
  sampleMap,
  type ValueMap,
} from '../src/photo-depth';

/** A camera at 1.4 m looking straight along −Z (session space), with a portrait lens. */
const place: ArPlace = {
  view: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0, 1],
  projection: [2.4, 0, 0, 0, 0, 1.1, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0],
};

/** The ray through a point of the picture, in session space (the camera is not turned). */
function rayAt(x: number, y: number): Vec3 {
  const p = place.projection;
  return [(2 * x - 1 + p[8]) / p[0], (1 - 2 * y + p[9]) / p[5], -1];
}

/** A room seen from the camera: a wall `wall` m ahead, the floor at y = 0. Depth along the axis. */
function depthOfRay(x: number, y: number, wall: number): { depth: number; point: Vec3 } {
  const r = rayAt(x, y);
  let depth = wall;
  if (r[1] < 0) depth = Math.min(wall, 1.4 / -r[1]);
  return { depth, point: [r[0] * depth, 1.4 + r[1] * depth, -depth] };
}

/** Seeded noise, so the tests do not flicker. */
function noise(seed = 7) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647 - 0.5;
  };
}

/** The model's map of the room: an inverse depth with a scale and a shift it does not know. */
function modelMap(wall: number, scale = 3, shift = 0.5, jitter = 0.002): ValueMap {
  const { inputWidth: width, inputHeight: height } = PHOTO_DEPTH;
  const rand = noise();
  const data = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const { depth } = depthOfRay((i + 0.5) / width, (j + 0.5) / height, wall);
      data[j * width + i] = scale / depth + shift + jitter * rand();
    }
  }
  return { data, width, height };
}

/** The hit grid (5 × 7) on the room's surfaces, as ARCore would find them. */
function gridHits(wall: number, keep: (x: number, y: number) => boolean = () => true): Vec3[] {
  const hits: Vec3[] = [];
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 5; c++) {
      const x = (c + 0.5) / 5;
      const y = (r + 0.5) / 7;
      if (keep(x, y)) hits.push(depthOfRay(x, y, wall).point);
    }
  }
  return hits;
}

describe('modelInput and sampleMap', () => {
  it('normalizes each color into its own plane', () => {
    const input = modelInput([255, 0, 128, 255, 0, 255, 0, 255], 2, 1);
    expect(input).toHaveLength(6);
    expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229, 5);
    expect(input[2]).toBeCloseTo((0 - 0.456) / 0.224, 5);
    expect(input[4]).toBeCloseTo((128 / 255 - 0.406) / 0.225, 5);
  });

  it('interpolates between pixels and holds at the edges', () => {
    const map: ValueMap = { data: [0, 10, 20, 30], width: 2, height: 2 };
    expect(sampleMap(map, 0.5, 0.5)).toBeCloseTo(15, 5);
    expect(sampleMap(map, 0, 0)).toBe(0);
    expect(sampleMap(map, 1, 1)).toBe(30);
  });
});

describe('hitInPhoto', () => {
  it('finds where a point shows and how far ahead it is', () => {
    const hit = hitInPhoto(place, [0, 1.4, -2]);
    expect(hit).toMatchObject({ x: 0.5, y: 0.5 });
    expect(hit!.depthM).toBeCloseTo(2, 6);
    expect(hitInPhoto(place, [0, 1.4, 2])).toBeNull();
    expect(hitInPhoto(place, [5, 1.4, -1])).toBeNull();
  });
});

describe('fitDisparity', () => {
  const pairs = [1, 1.5, 2, 3, 4].map((d) => ({ value: 3 / d + 0.5, depthM: d }));

  it('recovers the scale and the shift from hits at different distances', () => {
    const fit = fitDisparity(pairs)!;
    expect(fit.mode).toBe('affine');
    expect(fit.scale).toBeCloseTo(3, 4);
    expect(fit.shift).toBeCloseTo(0.5, 4);
    expect(depthFrom(3 / 2.5 + 0.5, fit)).toBeCloseTo(2.5, 4);
  });

  it('drops a hit that disagrees', () => {
    const fit = fitDisparity([...pairs, { value: 3 / 2 + 0.5, depthM: 3.5 }])!;
    expect(fit.used).toBe(5);
    expect(fit.errorShare).toBeLessThan(1e-3);
  });

  it('fits the scale alone when every hit is about as far, and needs enough hits', () => {
    const fit = fitDisparity([2, 2.1, 2.05, 2.2].map((d) => ({ value: 3 / d, depthM: d })))!;
    expect(fit.mode).toBe('scale');
    expect(fit.scale).toBeCloseTo(3, 4);
    expect(fitDisparity(pairs.slice(0, 3))).toBeNull();
  });

  it('gives no depth beyond what the fit can reach', () => {
    expect(depthFrom(0.4, { scale: 3, shift: 0.5, mode: 'affine', used: 5, errorShare: 0 })).toBeNull();
  });
});

describe('photoMark', () => {
  it('measures a wall straight ahead from the hits on the floor and the wall round it', () => {
    const mark = photoMark(modelMap(3), place, gridHits(3), 3.01, 8);
    expect(mark.fitMode).toBe('affine');
    expect(mark.hitsUsed).toBeGreaterThanOrEqual(PHOTO_DEPTH.minHits);
    expect(mark.depthM!).toBeCloseTo(3, 2);
    expect(mark.axisM!).toBeCloseTo(3, 2);
    expect(mark.flatM!).toBeLessThan(0.01);
    expect(mark.hitM).toBe(3.01);
    expect(mark.modelSeconds).toBe(8);
    expect(mark.validShare).toBeGreaterThan(0.9);
  });

  it('fits the scale alone when only the wall shows, and is still right about it', () => {
    const mark = photoMark(
      modelMap(1.2),
      place,
      gridHits(1.2, (_, y) => y < 0.8),
      null,
      1,
    );
    expect(mark.fitMode).toBe('scale');
    expect(mark.depthM!).toBeCloseTo(1.2, 2);
  });

  it('keeps the hits in the middle out of the fit', () => {
    const all = photoMark(modelMap(2), place, gridHits(2), null, 1);
    const middleOnly = photoMark(
      modelMap(2),
      place,
      gridHits(2, (x, y) => Math.abs(x - 0.5) < 0.15 && Math.abs(y - 0.5) < 0.15),
      null,
      1,
    );
    expect(all.hitsFound).toBeLessThan(35);
    expect(middleOnly.hitsFound).toBe(0);
    expect(middleOnly.depthM).toBeNull();
    expect(middleOnly.fitMode).toBeNull();
  });
});

describe('photoTestStep', () => {
  it('asks to get located, then for a wall farther each time, then to finish', () => {
    expect(photoTestStep(false, 0, false)).toMatchObject({ key: 'photoTest.step.locate', canMeasure: false });
    expect(photoTestStep(true, 0, false)).toMatchObject({ key: 'photoTest.step.mark', canMeasure: true });
    expect(photoTestStep(true, 0, true)).toMatchObject({ key: 'photoTest.step.measuring', canMeasure: false });
    expect(photoTestStep(true, 1, false)).toMatchObject({
      key: 'photoTest.step.markNext',
      values: { n: 1, meters: 2 },
    });
    expect(photoTestStep(true, PHOTO_MARKS_ASKED, false).key).toBe('photoTest.step.marksDone');
  });
});

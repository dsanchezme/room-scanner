import { describe, expect, it } from 'vitest';
import type { SurfaceImage } from '../src/room-texture';
import {
  balanced,
  chroma,
  floorPattern,
  fromHex,
  hex,
  patternImage,
  solidImage,
  surfaceColor,
  whiteBalance,
  type Rgb,
} from '../src/surface-color';

/** A repeatable noise in [−1, 1]. */
function noise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/**
 * A picture of a floor `sizeM` across, `texel` meters a pixel, each pixel the mean of 4 × 4 points
 * (a photo blurs thin joints rather than skip them), with noise and light falling off across it.
 */
function floorImage(colorAt: (x: number, z: number) => Rgb, sizeM = 2, texel = 0.0125, seed = 1): SurfaceImage {
  const n = Math.round(sizeM / texel);
  const data = new Uint8ClampedArray(n * n * 4);
  const rnd = noise(seed);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const sum = [0, 0, 0];
      for (let a = 0; a < 4; a++) {
        for (let b = 0; b < 4; b++) {
          const c = colorAt((i + (a + 0.5) / 4) * texel, (j + (b + 0.5) / 4) * texel);
          for (let k = 0; k < 3; k++) sum[k] += c[k] / 16;
        }
      }
      const light = 1 - 0.15 * (i / n) - 0.05 * (j / n);
      const grain = rnd() * 6;
      data.set([sum[0] * light + grain, sum[1] * light + grain, sum[2] * light + grain, 255], (j * n + i) * 4);
    }
  }
  return { width: n, height: n, data, texel, seen: 1, mask: new Uint8Array(n * n).fill(1) };
}

const near = (pos: number, period: number, phase: number, half: number) => {
  const d = (((pos - phase) % period) + period) % period;
  return Math.min(d, period - d) < half;
};

describe('the color of a surface', () => {
  it('is the middle of what was seen, leaving out shadows, lamps and its edges', () => {
    const n = 40;
    const data = new Uint8ClampedArray(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      const [x, y] = [i % n, Math.floor(i / n)];
      // A cream wall, a dark band at its foot (another surface), a bright spot (a lamp).
      const c: Rgb = y > 37 ? [40, 40, 40] : x > 30 && y < 6 ? [255, 255, 255] : [230, 220, 190];
      data.set([...c, 255], i * 4);
    }
    expect(surfaceColor({ width: n, height: n, data, texel: 0.02, seen: 1 })).toEqual([230, 220, 190]);
  });

  it('leaves out its doors and windows, and what no photo saw', () => {
    const n = 20;
    const data = new Uint8ClampedArray(n * n * 4);
    const mask = new Uint8Array(n * n);
    for (let i = 0; i < n * n; i++) {
      const [x, y] = [i % n, Math.floor(i / n)];
      data.set(x >= 5 && x < 10 ? [120, 70, 30, 255] : y < 8 ? [10, 200, 10, 255] : [200, 200, 205, 255], i * 4);
      mask[i] = y < 8 ? 0 : 1;
    }
    const image: SurfaceImage = { width: n, height: n, data, texel: 0.02, seen: 0.6, mask };
    expect(surfaceColor(image, { exclude: [{ x0: 5, y0: 0, x1: 10, y1: 20 }] })).toEqual([200, 200, 205]);
    expect(surfaceColor(image, { area: { x0: 5, y0: 0, x1: 10, y1: 20 } })).toEqual([120, 70, 30]);
  });

  it('has none when too little was seen', () => {
    expect(surfaceColor({ width: 2, height: 2, data: new Uint8ClampedArray(16), texel: 1, seen: 1 })).toBeNull();
  });
});

describe('white balance', () => {
  it('turns a white ceiling under a warm bulb white again, and the walls with it', () => {
    const gains = whiteBalance([236, 222, 196]);
    const ceiling = balanced([236, 222, 196], gains);
    expect(chroma(ceiling)).toBeLessThan(0.02);
    // A blue wall under the same light stays blue.
    const wall = balanced([120, 140, 170], gains);
    expect(wall[2]).toBeGreaterThan(wall[0]);
  });

  it('leaves the colors alone when the ceiling is clearly colored (wood)', () => {
    expect(whiteBalance([150, 100, 60])).toEqual([1, 1, 1]);
    expect(whiteBalance(null)).toEqual([1, 1, 1]);
  });

  it('writes and reads colors as #rrggbb', () => {
    expect(hex([255, 16, 0])).toBe('#ff1000');
    expect(fromHex('#FF1000')).toEqual([255, 16, 0]);
    expect(fromHex('red')).toBeNull();
    expect(solidImage([1, 2, 3], 2).data.slice(0, 4)).toEqual(new Uint8ClampedArray([1, 2, 3, 255]));
  });
});

describe('floors with a pattern', () => {
  it('finds square tiles, their size, joints and colors', () => {
    const image = floorImage((x, z) =>
      near(x, 0.6, 0.13, 0.003) || near(z, 0.6, 0.41, 0.003) ? [90, 85, 80] : [215, 210, 200],
    );
    const found = floorPattern(image);
    expect(found.kind).toBe('tiles');
    if (found.kind !== 'tiles') return;
    expect(found.sizeX).toBeCloseTo(0.6, 1);
    expect(found.sizeZ).toBe(found.sizeX);
    expect(Math.abs(found.sizeX - 0.6)).toBeLessThan(0.02);
    // The joints are where they are, within a pixel or two.
    const offBy = (phase: number, want: number) => Math.min(Math.abs(phase - want), 0.6 - Math.abs(phase - want));
    expect(offBy(found.phaseX % 0.6, 0.13)).toBeLessThan(0.03);
    expect(offBy(found.phaseZ % 0.6, 0.41)).toBeLessThan(0.03);
    expect(found.joint[0]).toBeLessThan(found.color[0]);
  });

  it('finds rectangular tiles', () => {
    const found = floorPattern(
      floorImage((x, z) => (near(x, 0.6, 0, 0.003) || near(z, 0.3, 0, 0.003) ? [70, 70, 70] : [240, 240, 235])),
    );
    expect(found).toMatchObject({ kind: 'tiles' });
    if (found.kind !== 'tiles') return;
    expect(Math.abs(found.sizeX - 0.6)).toBeLessThan(0.02);
    expect(Math.abs(found.sizeZ - 0.3)).toBeLessThan(0.02);
  });

  it('finds planks running along x from boards of slightly different tones', () => {
    const tone = noise(7);
    const tones = Array.from({ length: 20 }, () => 1 + tone() * 0.12);
    const found = floorPattern(
      floorImage((x, z) => {
        const row = Math.floor(z / 0.19);
        // Boards end at staggered places along x; their joints are faint.
        if (near(z, 0.19, 0, 0.002) || near(x + row * 0.37, 1.2, 0, 0.002)) return [100, 70, 45];
        const t = tones[row % tones.length];
        return [160 * t, 115 * t, 75 * t];
      }),
    );
    expect(found).toMatchObject({ kind: 'planks', along: 'x' });
    if (found.kind !== 'planks') return;
    expect(Math.abs(found.width - 0.19)).toBeLessThan(0.015);
  });

  it('finds a plain floor plain, even with noise and uneven light', () => {
    expect(floorPattern(floorImage(() => [180, 170, 160])).kind).toBe('plain');
  });

  it('finds a plain floor plain when its look is random (marble, a rug)', () => {
    const rnd = noise(3);
    // Spots of random size, place and tone.
    const spots = Array.from({ length: 300 }, () => ({
      x: rnd() + 1,
      z: rnd() + 1,
      r: 0.03 + (rnd() + 1) * 0.06,
      t: rnd() * 30,
    }));
    const found = floorPattern(
      floorImage((x, z) => {
        let t = 0;
        for (const s of spots) if ((x - s.x) ** 2 + (z - s.z) ** 2 < s.r ** 2) t += s.t;
        return [190 + t, 185 + t, 180 + t];
      }),
    );
    expect(found.kind).toBe('plain');
  });
});

describe('a clean picture of the floor', () => {
  it('draws tiles with their joints where they were found', () => {
    const img = patternImage(
      {
        kind: 'tiles',
        color: [200, 200, 200],
        joint: [80, 80, 80],
        sizeX: 0.5,
        sizeZ: 0.5,
        phaseX: 0.105,
        phaseZ: 0.105,
      },
      { x0: 0, z0: 0, sizeX: 2, sizeZ: 1 },
    );
    expect([img.width, img.height]).toEqual([200, 100]);
    const at = (i: number, j: number) => img.data[(j * img.width + i) * 4];
    expect(at(10, 50)).toBe(80); // x = 0.105: on a joint
    expect(at(30, 30)).toBe(200);
  });

  it('draws planks with joints between the boards', () => {
    const img = patternImage(
      { kind: 'planks', color: [160, 110, 70], joint: [90, 60, 40], width: 0.2, along: 'x', phase: 0.005 },
      { x0: 0, z0: 0, sizeX: 1, sizeZ: 1 },
    );
    const at = (i: number, j: number) => img.data[(j * img.width + i) * 4];
    expect(at(50, 20)).toBe(90); // z = 0.205: between two boards
    expect(Math.abs(at(50, 10) - 160)).toBeLessThan(10);
  });

  it('keeps a large floor under the size limit', () => {
    const img = patternImage(
      { kind: 'tiles', color: [1, 1, 1], joint: [0, 0, 0], sizeX: 1, sizeZ: 1, phaseX: 0, phaseZ: 0 },
      { x0: 0, z0: 0, sizeX: 20, sizeZ: 5 },
    );
    expect(img.width).toBe(1024);
    expect(solidImage([5, 5, 5]).width).toBe(4);
  });
});

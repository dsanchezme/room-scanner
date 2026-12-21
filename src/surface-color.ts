import type { RgbaImage } from './phone-object';
import type { SurfaceImage } from './room-texture';

/**
 * The colors of a room made on the phone: one solid color per wall, floor, ceiling, door and
 * window instead of pictures made from the photos, which mix the light of each photo, blur and
 * stitch badly, and look worse than a clean color. Floors with tiles or planks keep that look:
 * their size and joints are found in a fine picture of the floor, and a clean repeating picture
 * is drawn from them in the measured colors. Pure, so every rule is unit tested.
 *
 * A surface's color is the middle of what the photos saw of it: away from its edges (another
 * surface's color bleeds in there), away from its doors and windows, and leaving out the darkest
 * and brightest fifth (shadows, lamps, reflections).
 */

/** A color: red, green, blue, 0–255. */
export type Rgb = [number, number, number];

/** A rectangle of a surface's picture, in pixels: columns x0 to x1, rows y0 to y1 (ends left out). */
export interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const COLOR = {
  /** Share of a surface's width and height left out at each edge. */
  inset: 0.08,
  /** Shares of the brightness order kept: the middle. */
  low: 0.2,
  high: 0.8,
  /** Fewer seen pixels than this and the surface has no color of its own. */
  minPixels: 20,
  /**
   * A reference (the ceiling) duller than this (chroma, 0–1) is taken to be white or gray under
   * tinted light: a warm bulb makes white about 0.17.
   */
  neutralChroma: 0.22,
  /** Gains of the white balance stay within this. */
  maxGain: 1.2,
} as const;

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** The middle color of the seen pixels in `area` (all the picture by default), leaving out `exclude`. */
export function surfaceColor(
  image: SurfaceImage,
  options: { area?: PixelRect; exclude?: readonly PixelRect[]; inset?: number } = {},
  cfg = COLOR,
): Rgb | null {
  const area = options.area ?? { x0: 0, y0: 0, x1: image.width, y1: image.height };
  const inset = options.inset ?? cfg.inset;
  const [dx, dy] = [(area.x1 - area.x0) * inset, (area.y1 - area.y0) * inset];
  const [x0, x1] = [Math.max(0, Math.round(area.x0 + dx)), Math.min(image.width, Math.round(area.x1 - dx))];
  const [y0, y1] = [Math.max(0, Math.round(area.y0 + dy)), Math.min(image.height, Math.round(area.y1 - dy))];
  const exclude = options.exclude ?? [];
  const pixels: { l: number; k: number }[] = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * image.width + x;
      if (image.mask && !image.mask[i]) continue;
      if (exclude.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1)) continue;
      const k = i * 4;
      pixels.push({ l: luma(image.data[k], image.data[k + 1], image.data[k + 2]), k });
    }
  }
  if (pixels.length < cfg.minPixels) return null;
  pixels.sort((a, b) => a.l - b.l);
  const kept = pixels.slice(Math.floor(pixels.length * cfg.low), Math.ceil(pixels.length * cfg.high));
  const sum = [0, 0, 0];
  for (const { k } of kept) for (let c = 0; c < 3; c++) sum[c] += image.data[k + c];
  return sum.map((v) => Math.round(v / kept.length)) as Rgb;
}

/** How colorful a color is (0 gray, 1 pure): (max − min) / max. */
export function chroma([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  return max ? (max - Math.min(r, g, b)) / max : 0;
}

/**
 * Gains that turn `reference` gray, when it is dull enough to be white or gray under tinted
 * light (a warm bulb turns a white ceiling yellow); none when it is clearly colored itself.
 */
export function whiteBalance(reference: Rgb | null, cfg = COLOR): Rgb {
  if (!reference || chroma(reference) > cfg.neutralChroma) return [1, 1, 1];
  const mean = (reference[0] + reference[1] + reference[2]) / 3;
  return reference.map((v) => Math.min(cfg.maxGain, Math.max(1 / cfg.maxGain, mean / Math.max(v, 1)))) as Rgb;
}

/** A color with gains applied. */
export function balanced(color: Rgb, gains: Rgb): Rgb {
  return color.map((v, c) => Math.max(0, Math.min(255, Math.round(v * gains[c])))) as Rgb;
}

/** `#rrggbb`. */
export function hex(color: Rgb): string {
  return `#${color.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Reads `#rrggbb`, or null. */
export function fromHex(text: string): Rgb | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

/** A small picture of one color, for a part of the model. */
export function solidImage(color: Rgb, size = 4): RgbaImage {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([color[0], color[1], color[2], 255], i * 4);
  return { width: size, height: size, data };
}

// ---------- Floors with a pattern ----------

/**
 * What a floor looks like: one color, tiles (a grid of joints along x and z), or planks (long
 * boards running along x or z, side by side). Sizes in meters, ESTIMATED from the photos; phases
 * are where a joint lies, from the picture's origin (meters).
 */
export type FloorPattern =
  | { kind: 'plain'; color: Rgb }
  | { kind: 'tiles'; color: Rgb; joint: Rgb; sizeX: number; sizeZ: number; phaseX: number; phaseZ: number }
  | { kind: 'planks'; color: Rgb; joint: Rgb; width: number; along: 'x' | 'z'; phase: number };

export const PATTERN = {
  /** Repeats looked for (meters): from a small tile to a large one. */
  minPeriodM: 0.1,
  maxPeriodM: 1.25,
  /** How alike the floor must be to itself one repeat away (correlation, 0–1). */
  minCorrelation: 0.35,
  /** …and the repeat must stand out this much (spread of the brightness profile over its mean). */
  minContrast: 0.012,
  /**
   * Everything slower than this (meters) is taken out first: the light across the room, and the
   * tones of single boards, leaving the joints and the edges between boards and tiles.
   */
  trendM: 0.08,
  /** Columns or rows with fewer seen pixels than this share are left out. */
  minSeen: 0.3,
  /** Tiles whose sides differ less than this ratio are square. */
  squareRatio: 1.18,
} as const;

/**
 * Looks for tiles or planks in a fine picture of the floor (about 1 cm a pixel; columns run
 * along x, rows along z). A repeat in both directions is tiles, in one only planks (their width
 * across them), none a plain floor. Joints are where the repeat is darkest.
 */
export function floorPattern(image: SurfaceImage, cfg = PATTERN): FloorPattern {
  const color = surfaceColor(image, { inset: 0 }) ?? [200, 200, 200];
  const { width: w, height: h, data, mask } = image;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  const seenAt = (i: number) => !mask || mask[i] === 1;
  // Brightness along x (mean of each column) and along z (mean of each row).
  const columns = profile(w, h, (a, b) => a + b * w, lum, seenAt, cfg.minSeen);
  const rows = profile(h, w, (a, b) => b + a * w, lum, seenAt, cfg.minSeen);
  const px = repeatOf(columns, image.texel, cfg);
  const pz = repeatOf(rows, image.texel, cfg);
  if (!px && !pz) return { kind: 'plain', color };
  // Joint pixels: within a pixel of the lines; their color, else the floor's a little darker.
  const onJoint = (i: number) => {
    const [x, y] = [i % w, Math.floor(i / w)];
    const near = (pos: number, rep: Repeat | null) => {
      if (!rep) return false;
      const d = (((pos - rep.phase) % rep.period) + rep.period) % rep.period;
      return d < 1 || rep.period - d < 1;
    };
    return near(x, px) || near(y, pz);
  };
  // Joints blur into the pixels beside them: the tiles' color is the brighter middle of the rest,
  // the joints' the darker half of theirs.
  const joint = middleWhere(image, (i) => seenAt(i) && onJoint(i), 0, 0.5) ?? color;
  const body = middleWhere(image, (i) => seenAt(i) && !onJoint(i), 0.3, 0.9) ?? color;
  const jointColor: Rgb =
    luma(...joint) < luma(...body) * 0.97 ? joint : (body.map((v) => Math.round(v * 0.82)) as Rgb);
  const meters = (rep: Repeat) => ({ size: rep.period * image.texel, phase: (rep.phase + 0.5) * image.texel });
  if (px && pz) {
    let [sx, sz] = [meters(px).size, meters(pz).size];
    if (Math.max(sx, sz) / Math.min(sx, sz) < cfg.squareRatio) sx = sz = (sx + sz) / 2;
    return {
      kind: 'tiles',
      color: body,
      joint: jointColor,
      sizeX: round3(sx),
      sizeZ: round3(sz),
      phaseX: round3(meters(px).phase),
      phaseZ: round3(meters(pz).phase),
    };
  }
  // A repeat across x means boards side by side along x: they run along z; and the other way round.
  const rep = (px ?? pz)!;
  return {
    kind: 'planks',
    color: body,
    joint: jointColor,
    width: round3(meters(rep).size),
    along: px ? 'z' : 'x',
    phase: round3(meters(rep).phase),
  };
}

interface Repeat {
  /** Pixels. */
  period: number;
  /** Pixel where a joint (the darkest part of the repeat) lies. */
  phase: number;
}

/** Mean brightness of each of `n` lines of `m` pixels; NaN for a line too little seen. */
function profile(
  n: number,
  m: number,
  index: (line: number, along: number) => number,
  lum: Float32Array,
  seenAt: (i: number) => boolean,
  minSeen: number,
): Float64Array {
  const out = new Float64Array(n);
  for (let a = 0; a < n; a++) {
    let sum = 0;
    let count = 0;
    for (let b = 0; b < m; b++) {
      const i = index(a, b);
      if (!seenAt(i)) continue;
      sum += lum[i];
      count++;
    }
    out[a] = count >= minSeen * m ? sum / count : NaN;
  }
  return out;
}

/** The repeat of a brightness profile, if it has a clear one. */
function repeatOf(line: Float64Array, texel: number, cfg: typeof PATTERN): Repeat | null {
  const n = line.length;
  const half = Math.max(1, Math.round(cfg.trendM / texel / 2));
  // Take out the slow changes of light: each value less the mean around it.
  const detrended = new Float64Array(n).fill(NaN);
  let level = 0;
  let levelCount = 0;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(line[i])) continue;
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) {
      if (Number.isNaN(line[j])) continue;
      sum += line[j];
      count++;
    }
    detrended[i] = line[i] - sum / count;
    level += line[i];
    levelCount++;
  }
  if (levelCount < n / 3) return null;
  level /= levelCount;
  let spread = 0;
  for (const v of detrended) if (!Number.isNaN(v)) spread += v * v;
  spread = Math.sqrt(spread / levelCount);
  if (spread / Math.max(level, 1) < cfg.minContrast) return null;
  const minLag = Math.max(2, Math.round(cfg.minPeriodM / texel));
  const maxLag = Math.min(Math.round(cfg.maxPeriodM / texel), Math.floor(n / 2));
  if (maxLag <= minLag + 1) return null;
  // Edge strength: a joint, or the step from one board's tone to the next, each counts the same
  // whatever its sign, so boards of random tones still repeat at their width.
  let edgeMean = 0;
  for (const v of detrended) if (!Number.isNaN(v)) edgeMean += Math.abs(v);
  edgeMean /= levelCount;
  const edges = detrended.map((v) => (Number.isNaN(v) ? NaN : Math.abs(v) - edgeMean));
  const corr = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) corr[lag] = correlation(edges, lag);
  // Peaks of the correlation; the shortest one well up towards the strongest is the repeat: the
  // others are its multiples, and a long lag, with fewer values to compare, can come out higher
  // by chance.
  const peaks: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (corr[lag] >= cfg.minCorrelation && corr[lag] >= corr[lag - 1] && corr[lag] >= corr[lag + 1]) peaks.push(lag);
  }
  if (!peaks.length) return null;
  const best = Math.max(...peaks.map((lag) => corr[lag]));
  const lag = peaks.find((l) => corr[l] >= 0.6 * best)!;
  // Between pixels: the top of a parabola through the peak and its neighbors.
  const [a, b, c] = [corr[lag - 1], corr[lag], corr[lag + 1]];
  const shift = a - 2 * b + c < 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
  const period = lag + Math.max(-0.5, Math.min(0.5, shift));
  // Where the joints are: the strongest edges of the profile folded onto one repeat.
  const bins = Math.max(2, Math.round(period));
  const sums = new Float64Array(bins);
  const counts = new Float64Array(bins);
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(edges[i])) continue;
    const bin = Math.floor(((i % period) / period) * bins) % bins;
    sums[bin] += edges[i];
    counts[bin]++;
  }
  let strongest = 0;
  for (let k = 1; k < bins; k++) {
    if (counts[k] && (!counts[strongest] || sums[k] / counts[k] > sums[strongest] / counts[strongest])) strongest = k;
  }
  return { period, phase: ((strongest + 0.5) / bins) * period };
}

/** Normalized correlation of a profile with itself `lag` pixels on, over the values both have. */
function correlation(v: Float64Array, lag: number): number {
  let [sab, saa, sbb] = [0, 0, 0];
  for (let i = 0; i + lag < v.length; i++) {
    const [a, b] = [v[i], v[i + lag]];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    sab += a * b;
    saa += a * a;
    sbb += b * b;
  }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}

/** Mean color of the pixels `keep` takes, between the shares `low` and `high` of their brightness order. */
function middleWhere(image: SurfaceImage, keep: (i: number) => boolean, low: number, high: number): Rgb | null {
  const picked: { l: number; k: number }[] = [];
  for (let i = 0; i < image.width * image.height; i++) {
    if (!keep(i)) continue;
    const k = i * 4;
    picked.push({ l: luma(image.data[k], image.data[k + 1], image.data[k + 2]), k });
  }
  if (!picked.length) return null;
  picked.sort((a, b) => a.l - b.l);
  const kept = picked.slice(Math.floor(picked.length * low), Math.max(1, Math.ceil(picked.length * high)));
  const sum = [0, 0, 0];
  for (const { k } of kept) for (let c = 0; c < 3; c++) sum[c] += image.data[k + c];
  return sum.map((v) => Math.round(v / kept.length)) as Rgb;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** A pattern found in a picture whose origin is at (x0, z0), with its joints placed in the room's own frame. */
export function placePattern(pattern: FloorPattern, x0: number, z0: number): FloorPattern {
  if (pattern.kind === 'tiles') return { ...pattern, phaseX: pattern.phaseX + x0, phaseZ: pattern.phaseZ + z0 };
  if (pattern.kind === 'planks') return { ...pattern, phase: pattern.phase + (pattern.along === 'x' ? z0 : x0) };
  return pattern;
}

/** A pattern's colors with gains applied (`whiteBalance`). */
export function balancedPattern(pattern: FloorPattern, gains: Rgb): FloorPattern {
  const color = balanced(pattern.color, gains);
  return pattern.kind === 'plain'
    ? { ...pattern, color }
    : { ...pattern, color, joint: balanced(pattern.joint, gains) };
}

/**
 * Colors used where the photos saw too little of a part to have its own; a window's glass is
 * always drawn this way, since what shows through it is the outside, not the window.
 */
export const FALLBACK = {
  wall: [232, 230, 226] as Rgb,
  floor: [185, 175, 160] as Rgb,
  ceiling: [244, 244, 242] as Rgb,
  door: [150, 112, 78] as Rgb,
  glass: [182, 204, 220] as Rgb,
  /** A translucent roof: the sky's light through it, not a color of its own. */
  roof: [226, 236, 244] as Rgb,
};

/** Planks are drawn this long (meters): their ends cannot be told apart in the photos, so a usual length is drawn. */
export const PLANK_LENGTH_M = 1.2;

/**
 * A clean picture of a floor `sizeX × sizeZ` meters from (x0, z0), at about `texel` meters a
 * pixel (coarser if it would pass `maxSide` pixels): the plain color, tiles with their joints,
 * or planks with slightly different tones and staggered ends. Rows run along z.
 */
export function patternImage(
  pattern: FloorPattern,
  area: { x0: number; z0: number; sizeX: number; sizeZ: number },
  texel = 0.01,
  maxSide = 1024,
): RgbaImage {
  if (pattern.kind === 'plain') return solidImage(pattern.color);
  const step = Math.max(texel, Math.max(area.sizeX, area.sizeZ) / maxSide);
  const width = Math.max(1, Math.round(area.sizeX / step));
  const height = Math.max(1, Math.round(area.sizeZ / step));
  const data = new Uint8ClampedArray(width * height * 4);
  // A joint is at least a pixel wide, and about 4 mm otherwise.
  const jointHalf = Math.max(step, 0.004) / 2;
  const onLine = (pos: number, period: number, phase: number) => {
    const d = (((pos - phase) % period) + period) % period;
    return Math.min(d, period - d) <= jointHalf;
  };
  for (let j = 0; j < height; j++) {
    const z = area.z0 + (j + 0.5) * step;
    for (let i = 0; i < width; i++) {
      const x = area.x0 + (i + 0.5) * step;
      let color: Rgb = pattern.color;
      if (pattern.kind === 'tiles') {
        if (onLine(x, pattern.sizeX, pattern.phaseX) || onLine(z, pattern.sizeZ, pattern.phaseZ)) color = pattern.joint;
      } else {
        const [across, along] = pattern.along === 'x' ? [z, x] : [x, z];
        const row = Math.floor((across - pattern.phase) / pattern.width);
        const start = hash(row) * PLANK_LENGTH_M;
        const board = Math.floor((along - start) / PLANK_LENGTH_M);
        if (onLine(across, pattern.width, pattern.phase) || onLine(along, PLANK_LENGTH_M, start)) color = pattern.joint;
        else {
          // Boards differ a little in tone, as real ones do.
          const tone = 1 + (hash(row * 7919 + board) - 0.5) * 0.1;
          color = pattern.color.map((v) => Math.round(v * tone)) as Rgb;
        }
      }
      data.set([color[0], color[1], color[2], 255], (j * width + i) * 4);
    }
  }
  return { width, height, data };
}

/** A repeatable number in [0, 1) for an integer. */
function hash(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

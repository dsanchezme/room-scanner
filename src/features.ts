import type { Mask } from './hull';

/**
 * Finding the same small details of an object in two photos, so the phone can work out how the
 * object turned between them (`turntable.ts`). Pure and small on purpose: corners (Harris) inside
 * the object's outline, each described by the grey levels around it, matched by normalized
 * cross-correlation. Between two photos of a turn (about 15° apart) details look nearly the
 * same, which is all this needs.
 */

export interface GreyImage {
  width: number;
  height: number;
  /** Grey levels, row-major. */
  data: Float32Array;
}

export interface Feature {
  x: number;
  y: number;
  /** Normalized patch (zero mean, unit length), `PATCH × PATCH` values. */
  patch: Float32Array;
}

export interface Match {
  a: Feature;
  b: Feature;
  score: number;
}

/** Side of the square patch that describes a corner (odd). */
export const PATCH = 11;
const HALF = (PATCH - 1) / 2;
/** Corners per photo at most. */
export const MAX_FEATURES = 400;
/** Least correlation for two patches to be the same detail. */
export const MIN_SCORE = 0.8;
/** The best candidate must beat the second best by this much (Lowe's ratio, on 1 − score). */
const RATIO = 0.7;

export function toGrey(rgba: Uint8ClampedArray, width: number, height: number): GreyImage {
  const data = new Float32Array(width * height);
  for (let i = 0; i < data.length; i++) {
    data[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  return { width, height, data };
}

/** A 3 × 3 box blur, so pixel noise does not make corners. */
function blur(img: GreyImage): Float32Array {
  const { width: w, height: h, data } = img;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          sum += data[yy * w + xx];
          count++;
        }
      }
      out[y * w + x] = sum / count;
    }
  }
  return out;
}

/**
 * Corners inside the mask (which has the image's size), strongest first, at least `spacing`
 * pixels apart, and far enough from the outline that their patch is all object: a patch across
 * the outline would also show the background, which does not turn with the object.
 */
export function detectFeatures(img: GreyImage, mask: Mask, max = MAX_FEATURES, spacing = 4): Feature[] {
  const { width: w, height: h } = img;
  if (mask.width !== w || mask.height !== h) throw new Error('The mask must have the image size');
  const g = blur(img);
  const response = new Float32Array(w * h);
  const inner = erodedMask(mask, HALF);
  const k = 0.04;
  for (let y = HALF + 1; y < h - HALF - 1; y++) {
    for (let x = HALF + 1; x < w - HALF - 1; x++) {
      if (!inner[y * w + x]) continue;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const p = (y + dy) * w + x + dx;
          const ix = (g[p + 1] - g[p - 1]) / 2;
          const iy = (g[p + w] - g[p - w]) / 2;
          sxx += ix * ix;
          syy += iy * iy;
          sxy += ix * iy;
        }
      }
      response[y * w + x] = sxx * syy - sxy * sxy - k * (sxx + syy) ** 2;
    }
  }
  // Local maxima above a small share of the strongest response.
  let strongest = 0;
  for (const r of response) strongest = Math.max(strongest, r);
  const floor = strongest * 0.01;
  const candidates: { x: number; y: number; r: number }[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const r = response[y * w + x];
      if (r <= floor) continue;
      let peak = true;
      for (let dy = -1; dy <= 1 && peak; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx || dy) && response[(y + dy) * w + x + dx] > r) {
            peak = false;
            break;
          }
        }
      }
      if (peak) candidates.push({ x, y, r });
    }
  }
  candidates.sort((a, b) => b.r - a.r);
  const taken: Feature[] = [];
  const occupied = new Uint8Array(w * h);
  for (const c of candidates) {
    if (taken.length >= max) break;
    if (occupied[c.y * w + c.x]) continue;
    const patch = describe(img, c.x, c.y);
    if (!patch) continue;
    taken.push({ x: c.x, y: c.y, patch });
    for (let dy = -spacing; dy <= spacing; dy++) {
      for (let dx = -spacing; dx <= spacing; dx++) {
        const xx = c.x + dx;
        const yy = c.y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) occupied[yy * w + xx] = 1;
      }
    }
  }
  return taken;
}

/** The mask shrunk by `radius` pixels: a pixel stays when its whole square neighbourhood is object. */
export function erodedMask(mask: Mask, radius: number): Uint8Array {
  const { width: w, height: h, data } = mask;
  // Row pass then column pass, each a running count of object pixels.
  const rows = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let all = 1;
      for (let dx = -radius; dx <= radius && all; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= w || !data[y * w + xx]) all = 0;
      }
      rows[y * w + x] = all;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let all = 1;
      for (let dy = -radius; dy <= radius && all; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h || !rows[yy * w + x]) all = 0;
      }
      out[y * w + x] = all;
    }
  }
  return out;
}

/** The normalized patch around (x, y); null where it is flat (no detail to recognize). */
export function describe(img: GreyImage, x: number, y: number): Float32Array | null {
  const { width: w, height: h, data } = img;
  if (x < HALF || y < HALF || x >= w - HALF || y >= h - HALF) return null;
  const patch = new Float32Array(PATCH * PATCH);
  let mean = 0;
  for (let dy = -HALF, i = 0; dy <= HALF; dy++) {
    for (let dx = -HALF; dx <= HALF; dx++, i++) {
      patch[i] = data[(y + dy) * w + x + dx];
      mean += patch[i];
    }
  }
  mean /= patch.length;
  let norm = 0;
  for (let i = 0; i < patch.length; i++) {
    patch[i] -= mean;
    norm += patch[i] * patch[i];
  }
  norm = Math.sqrt(norm);
  if (norm < 1e-3 * patch.length) return null;
  for (let i = 0; i < patch.length; i++) patch[i] /= norm;
  return patch;
}

const correlate = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/**
 * Pairs of features that are the same detail: each one's best partner within `maxShift` pixels
 * (correlation at least `MIN_SCORE`, clearly better than the runner-up), kept only when the
 * choice is mutual.
 */
export function matchFeatures(a: readonly Feature[], b: readonly Feature[], maxShift: number): Match[] {
  const best = (from: Feature, pool: readonly Feature[]) => {
    let first = { index: -1, score: -Infinity };
    let second = -Infinity;
    pool.forEach((f, index) => {
      if (Math.abs(f.x - from.x) > maxShift || Math.abs(f.y - from.y) > maxShift) return;
      const score = correlate(from.patch, f.patch);
      if (score > first.score) {
        second = first.score;
        first = { index, score };
      } else if (score > second) {
        second = score;
      }
    });
    const distinct = second === -Infinity || 1 - first.score < RATIO * (1 - second);
    return first.score >= MIN_SCORE && distinct ? first : null;
  };
  const matches: Match[] = [];
  a.forEach((fa, ia) => {
    const forward = best(fa, b);
    if (!forward) return;
    const back = best(b[forward.index], a);
    if (back?.index === ia) matches.push({ a: fa, b: b[forward.index], score: forward.score });
  });
  return matches;
}

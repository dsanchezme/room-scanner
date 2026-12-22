import { projectPoint, type ArPlace } from './ar';
import { fitPlane, median, type DepthMarkSummary } from './depth-probe';
import type { Vec3 } from './hull';

/**
 * Depth from one camera picture, for phones whose ARCore gives no depth (`views/photo-depth-test.ts`).
 * A depth model (Depth Anything V2 Small, Apache-2.0, `public/models/`) gives, for each pixel, a
 * value that only orders the picture from near to far: an inverse depth up to an unknown scale and
 * shift. ARCore's hit tests in the same frame give true distances at a few points of the picture,
 * and fitting the model's values to them (`fitDisparity`) turns the whole picture into meters.
 * To judge that honestly, a mark's distance straight ahead comes from the fit to the hits away
 * from the middle of the picture, and is compared with the hit test straight ahead and the tape.
 * Pure, so it is unit tested; the model runs in `depth-worker.ts`.
 */

export const PHOTO_DEPTH = {
  /**
   * The picture the model is given, portrait, both sides multiples of 14 (its patch size). Smaller
   * than the model's 518 to keep a mid-range phone to seconds per picture [ESTIMATED].
   */
  inputWidth: 252,
  inputHeight: 560,
  /** The model's normalization (ImageNet), from its preprocessor config. */
  mean: [0.485, 0.456, 0.406],
  std: [0.229, 0.224, 0.225],
  /** Fewer hits than this cannot fit a scale and a shift. */
  minHits: 4,
  /** Hits whose depths span less than this ratio (far / near) cannot tell the shift: scale only. */
  minSpread: 1.25,
  /** Hits off the fit by more than this share of their distance (or twice the middle one) are dropped. */
  outlierShare: 0.1,
  /** Hits inside this box round the middle are kept out of the fit (shares of the picture, each way). */
  centerKeepOut: 0.15,
  /** The patch whose middle depth is the mark's distance (shares, each way from the middle). */
  centerHalf: 0.04,
  /** The part of the picture whose flatness is measured (shares, each way from the middle). */
  flatHalfX: 0.2,
  flatHalfY: 0.15,
} as const;

/** The model's input from an RGBA picture of `PHOTO_DEPTH`'s size: planes of R, G and B, normalized. */
export function modelInput(rgba: ArrayLike<number>, width: number, height: number, cfg = PHOTO_DEPTH): Float32Array {
  const plane = width * height;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (rgba[i * 4 + c] / 255 - cfg.mean[c]) / cfg.std[c];
  }
  return out;
}

/** A map of values over the picture, row by row from the top. */
export interface ValueMap {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** The map's value at a point of the picture (shares of its width and height), interpolated. */
export function sampleMap(map: ValueMap, x: number, y: number): number {
  const fx = Math.min(map.width - 1, Math.max(0, x * map.width - 0.5));
  const fy = Math.min(map.height - 1, Math.max(0, y * map.height - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(map.width - 1, x0 + 1);
  const y1 = Math.min(map.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const at = (xx: number, yy: number) => map.data[yy * map.width + xx];
  const top = at(x0, y0) * (1 - tx) + at(x1, y0) * tx;
  const bottom = at(x0, y1) * (1 - tx) + at(x1, y1) * tx;
  return top * (1 - ty) + bottom * ty;
}

/** A point of the picture (shares) and its true depth along the camera's axis (meters). */
export interface PhotoHit {
  x: number;
  y: number;
  depthM: number;
}

/** Where a surface hit (session space) shows in the picture, and how far ahead of the camera it is. */
export function hitInPhoto(place: ArPlace, point: Vec3): PhotoHit | null {
  const at = projectPoint(place, point);
  if (!at || at.x < 0 || at.x > 1 || at.y < 0 || at.y > 1) return null;
  const m = place.view;
  const d = [point[0] - m[12], point[1] - m[13], point[2] - m[14]];
  const depthM = -(d[0] * m[8] + d[1] * m[9] + d[2] * m[10]);
  return depthM > 0 ? { x: at.x, y: at.y, depthM } : null;
}

/**
 * The model's value as an inverse depth: `value = scale / depth + shift`. 'scale' when the hits
 * were all about as far away, so the shift was taken as 0.
 */
export interface DisparityFit {
  scale: number;
  shift: number;
  mode: 'affine' | 'scale';
  /** Hits the fit kept. */
  used: number;
  /** How far the kept hits are from the fit: root mean square, as a share of their distance. */
  errorShare: number;
}

/** A depth in meters from the model's value, or null where the fit gives none (beyond the horizon). */
export function depthFrom(value: number, fit: DisparityFit): number | null {
  const inverse = (value - fit.shift) / fit.scale;
  return inverse > 1e-3 ? 1 / inverse : null;
}

/**
 * Fits the model's values at the hits to their true depths, leaving out hits that disagree (a hit
 * on a feature point off the surface, an edge the model blurs). A least-squares fit is pulled by
 * such a hit, so the hits that agree are found first: every pair of hits (or every hit, for a
 * scale alone) gives a candidate fit, the one most hits agree with (within `outlierShare` of
 * their distance) wins, and the final fit is made from those hits. Null when fewer than
 * `minHits` agree. A grid of hits is a few dozen, so trying every pair is cheap.
 */
export function fitDisparity(
  pairs: readonly { value: number; depthM: number }[],
  cfg = PHOTO_DEPTH,
): DisparityFit | null {
  const valid = pairs.filter((p) => p.depthM > 0 && Number.isFinite(p.value));
  if (valid.length < cfg.minHits) return null;
  const affine = spreadOf(valid) >= cfg.minSpread;
  const candidates: { scale: number; shift: number }[] = [];
  for (let i = 0; i < valid.length; i++) {
    const a = valid[i];
    if (!affine) candidates.push({ scale: a.value * a.depthM, shift: 0 });
    else {
      for (let j = i + 1; j < valid.length; j++) {
        const b = valid[j];
        const dx = 1 / a.depthM - 1 / b.depthM;
        if (Math.abs(dx) < 1e-6) continue;
        const scale = (a.value - b.value) / dx;
        candidates.push({ scale, shift: a.value - scale / a.depthM });
      }
    }
  }
  let best: (typeof valid)[number][] = [];
  for (const candidate of candidates) {
    if (!(candidate.scale > 0)) continue;
    const agree = valid.filter((p) => relativeError(p, candidate) <= cfg.outlierShare);
    if (agree.length > best.length) best = agree;
  }
  if (best.length < cfg.minHits) return null;
  const fit = solve(best, cfg);
  return fit && finish(best, fit);
}

/** How far the farthest hit is over the nearest. */
function spreadOf(pairs: readonly { depthM: number }[]): number {
  const depths = pairs.map((p) => p.depthM);
  return Math.max(...depths) / Math.min(...depths);
}

function solve(pairs: readonly { value: number; depthM: number }[], cfg: typeof PHOTO_DEPTH) {
  if (pairs.length < cfg.minHits) return null;
  const spread = spreadOf(pairs);
  const xs = pairs.map((p) => 1 / p.depthM);
  const ys = pairs.map((p) => p.value);
  let scale: number;
  let shift = 0;
  let mode: DisparityFit['mode'] = 'affine';
  if (spread < cfg.minSpread) {
    mode = 'scale';
    scale = xs.reduce((s, x, i) => s + x * ys[i], 0) / xs.reduce((s, x) => s + x * x, 0);
  } else {
    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < n; i++) {
      sxy += (xs[i] - mx) * (ys[i] - my);
      sxx += (xs[i] - mx) ** 2;
    }
    scale = sxy / sxx;
    shift = my - scale * mx;
  }
  if (!(scale > 0) || !Number.isFinite(shift)) return null;
  return { scale, shift, mode };
}

function relativeError(p: { value: number; depthM: number }, fit: { scale: number; shift: number }): number {
  const inverse = (p.value - fit.shift) / fit.scale;
  if (!(inverse > 1e-3)) return Infinity;
  return Math.abs(1 / inverse - p.depthM) / p.depthM;
}

function finish(
  kept: readonly { value: number; depthM: number }[],
  fit: { scale: number; shift: number; mode: DisparityFit['mode'] },
): DisparityFit {
  const errors = kept.map((p) => relativeError(p, fit));
  const errorShare = Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length);
  return { ...fit, used: kept.length, errorShare };
}

/** One mark from a picture: the depth test's summary (one frame) and how the fit went. */
export interface PhotoMarkSummary extends DepthMarkSummary {
  /**
   * `depthM` is the distance from the camera to the plane fitted to the middle of the picture,
   * square to it: what a tape held level to a wall measures. This is the distance along the
   * camera's axis at the middle, which is longer when the phone is tilted.
   */
  axisM: number | null;
  /** Hits the fit kept, and how many there were away from the middle. */
  hitsUsed: number;
  hitsFound: number;
  fitMode: DisparityFit['mode'] | null;
  /** The fit's error at the hits it kept, as a share of their distance. */
  fitErrorShare: number | null;
  /** How long the model took, seconds. */
  modelSeconds: number;
}

/**
 * A mark from one picture: the model's map, the surface hits of the same frame (session space),
 * the hit test straight ahead (meters ahead, or null) and how long the model took. The plane of
 * the middle of the picture (its distance and flatness) and the distance along the axis come from
 * the fit to the hits away from the middle.
 */
export function photoMark(
  map: ValueMap,
  place: ArPlace,
  hits: readonly Vec3[],
  hitM: number | null,
  modelSeconds: number,
  cfg = PHOTO_DEPTH,
): PhotoMarkSummary {
  const inPhoto = hits.map((p) => hitInPhoto(place, p)).filter((h): h is PhotoHit => h !== null);
  const away = inPhoto.filter(
    (h) => Math.abs(h.x - 0.5) > cfg.centerKeepOut || Math.abs(h.y - 0.5) > cfg.centerKeepOut,
  );
  const fit = fitDisparity(
    away.map((h) => ({ value: sampleMap(map, h.x, h.y), depthM: h.depthM })),
    cfg,
  );
  const base = { frames: 1, noiseM: null, hitM, modelSeconds, hitsFound: away.length };
  if (!fit) {
    return {
      ...base,
      depthM: null,
      axisM: null,
      flatM: null,
      validShare: 0,
      hitsUsed: 0,
      fitMode: null,
      fitErrorShare: null,
    };
  }
  const at = (x: number, y: number) => depthFrom(sampleMap(map, x, y), fit);
  const center: number[] = [];
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      const d = at(0.5 + (i * cfg.centerHalf) / 2, 0.5 + (j * cfg.centerHalf) / 2);
      if (d !== null) center.push(d);
    }
  }
  const p = place.projection;
  const flat: Vec3[] = [];
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const x = 0.5 + ((i - 4) / 4) * cfg.flatHalfX;
      const y = 0.5 + ((j - 4) / 4) * cfg.flatHalfY;
      const d = at(x, y);
      // Camera coordinates through the projection, as `depth-probe.ts` does for ARCore's depth.
      if (d !== null) flat.push([((2 * x - 1 + p[8]) * d) / p[0], ((1 - 2 * y + p[9]) * d) / p[5], -d]);
    }
  }
  const plane = flat.length >= 3 ? fitPlane(flat) : null;
  // The camera is the origin of these coordinates: its distance to the plane through their middle.
  const middle = flat.reduce<Vec3>(
    (s, q) => [s[0] + q[0] / flat.length, s[1] + q[1] / flat.length, s[2] + q[2] / flat.length],
    [0, 0, 0],
  );
  let valid = 0;
  const grid = 16 * 12;
  for (let i = 0; i < 16; i++) for (let j = 0; j < 12; j++) if (at((i + 0.5) / 16, (j + 0.5) / 12) !== null) valid++;
  return {
    ...base,
    depthM: plane
      ? Math.abs(plane.normal[0] * middle[0] + plane.normal[1] * middle[1] + plane.normal[2] * middle[2])
      : null,
    axisM: median(center),
    flatM: plane?.rmsM ?? null,
    validShare: valid / grid,
    hitsUsed: fit.used,
    fitMode: fit.mode,
    fitErrorShare: fit.errorShare,
  };
}

/** Marks the test asks for (about 1, 2 and 3 meters from a wall). */
export const PHOTO_MARKS_ASKED = 3;

/** The one instruction shown over the camera in the photo depth test, as an i18n key and its values. */
export interface PhotoTestStep {
  key:
    | 'photoTest.step.locate'
    | 'photoTest.step.measuring'
    | 'photoTest.step.mark'
    | 'photoTest.step.markNext'
    | 'photoTest.step.marksDone';
  values?: Record<string, number>;
  /** The Measure button is offered. */
  canMeasure: boolean;
}

/** What the user should do now: get located, then measure a wall at about 1, 2 and 3 meters, then finish. */
export function photoTestStep(located: boolean, marks: number, measuring: boolean): PhotoTestStep {
  if (measuring) return { key: 'photoTest.step.measuring', canMeasure: false };
  if (!located) return { key: 'photoTest.step.locate', canMeasure: false };
  if (marks === 0) return { key: 'photoTest.step.mark', canMeasure: true };
  if (marks < PHOTO_MARKS_ASKED) {
    return { key: 'photoTest.step.markNext', values: { n: marks, meters: marks + 1 }, canMeasure: true };
  }
  return { key: 'photoTest.step.marksDone', values: { n: marks }, canMeasure: true };
}

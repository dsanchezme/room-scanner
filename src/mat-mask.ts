import { project, resizeCamera, type Camera, type Mask } from './hull';
import { matCamera, MAT_LAYOUTS, sheetToMat, type MatLayout, type MatPlace } from './mat';
import { labelRegions, regionMask } from './segment';

/**
 * Takes the scan mat out of an object's outline. The outline tool picks the object from the
 * point the user tapped, but a plain object (a block of butter) on a plain white sheet often
 * comes back joined to the sheet, and the hull would then be a slab the size of the mat.
 *
 * Each photo's place on the mat is known, so for every outline pixel we know where its ray meets
 * the sheet's plane. A pixel is the mat, not the object, when that point lies on the sheet and
 * its color is the paper's (sampled from the sheet's blank border in the same photo, so the
 * room's light is taken into account) or, over a marker, the ink's. The object's own pixels keep
 * their color even where their ray ends on the sheet behind them, so they stay. What is left is
 * the biggest region, with its holes filled (a glint on the object looks like paper too).
 */

/** Colors of the photo, row-major RGBA, sRGB. */
export interface MatImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Fewest paper samples to trust the paper's color. */
const MIN_PAPER_SAMPLES = 8;
/** Paper and ink are neutral: largest summed difference of chromaticity (r, g, b shares) from the paper's. */
const NEUTRAL = 0.06;
/** Darkest a lit or shaded bit of paper can be, as a share of the paper's brightness [ESTIMATED]. */
const PAPER_DARKEST = 0.4;
/** Brightest, past the paper's own (a glossy sheet under a lamp). */
const PAPER_BRIGHTEST = 1.35;
/** Markers are kept clear of the object by this much around their square, meters (blur, misprint). */
const MARKER_PAD = 0.002;
/** When trimming leaves less than this share of the outline, the object itself looked like the mat: keep it whole. */
const LEAST_KEPT = 0.1;
/** Spacing of the samples along the sheet's blank border, meters. */
const PAPER_STEP = 0.01;

type Rgb = [number, number, number];

/** Points of the blank border between the sheet's edge and its markers (meters, sheet coordinates). */
export function paperPoints(layout: MatLayout): [number, number][] {
  const inset = Math.min(...layout.markers.map((m) => Math.min(m.u, m.v))) / 2;
  const points: [number, number][] = [];
  for (let u = inset; u <= layout.width - inset + 1e-9; u += PAPER_STEP) {
    points.push([u, inset], [u, layout.height - inset]);
  }
  for (let v = inset + PAPER_STEP; v < layout.height - inset; v += PAPER_STEP) {
    points.push([inset, v], [layout.width - inset, v]);
  }
  return points;
}

const pixel = (image: MatImage, x: number, y: number): Rgb | null => {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= image.width || py >= image.height) return null;
  const i = (py * image.width + px) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
};

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * The paper's color in one photo: the median of the sheet's blank border where the photo shows
 * it. Null if too little of it is in view. `cam` is the photo's camera at the image's size.
 */
export function paperColor(image: MatImage, cam: Camera, layout: MatLayout): Rgb | null {
  const samples: Rgb[] = [];
  for (const [u, v] of paperPoints(layout)) {
    const p = sheetToMat(layout, u, v);
    const at = project(cam, p[0], p[1], p[2]);
    const c = at && pixel(image, at.px, at.py);
    if (c) samples.push(c);
  }
  if (samples.length < MIN_PAPER_SAMPLES) return null;
  return [0, 1, 2].map((k) => median(samples.map((s) => s[k]))) as Rgb;
}

/** True when `c` has the paper's tint (neutral like it), and how bright it is next to it. */
function compare(c: Rgb, paper: Rgb): { neutral: boolean; brightness: number } {
  const sc = c[0] + c[1] + c[2];
  const sp = paper[0] + paper[1] + paper[2];
  if (sc < 1 || sp < 1) return { neutral: true, brightness: sc / Math.max(sp, 1) };
  const diff =
    Math.abs(c[0] / sc - paper[0] / sp) + Math.abs(c[1] / sc - paper[1] / sp) + Math.abs(c[2] / sc - paper[2] / sp);
  return { neutral: diff < NEUTRAL, brightness: sc / sp };
}

/** Where on the sheet a pixel's ray meets the mat's plane, in sheet coordinates (meters); null if it misses. */
function sheetPoint(cam: Camera, layout: MatLayout, px: number, py: number): [number, number] | null {
  const x = (px - cam.cx) / cam.focal;
  const y = (cam.cy - py) / cam.focal;
  const d = [0, 1, 2].map((k) => cam.forward[k] + x * cam.right[k] + y * cam.up[k]);
  if (d[1] >= -1e-9) return null;
  const t = -cam.center[1] / d[1];
  if (t <= 0) return null;
  return [cam.center[0] + t * d[0] + layout.width / 2, cam.center[2] + t * d[2] + layout.height / 2];
}

const onMarker = (layout: MatLayout, u: number, v: number) =>
  layout.markers.some(
    (m) =>
      u >= m.u - MARKER_PAD &&
      u <= m.u + layout.marker + MARKER_PAD &&
      v >= m.v - MARKER_PAD &&
      v <= m.v + layout.marker + MARKER_PAD,
  );

/**
 * The outline without the scan mat (see the module comment). `cam` is the photo's camera in the
 * mat frame (meters, `matCamera`), at the mask's size; `image` is the photo, of the same shape at
 * any size. Returns the mask unchanged when the paper is not in view or the trim would leave
 * almost nothing.
 */
export function trimMat(mask: Mask, image: MatImage, cam: Camera, layout: MatLayout): Mask {
  const imageCam = resizeCamera(cam, image.width, image.height);
  const paper = paperColor(image, imageCam, layout);
  if (!paper) return mask;
  const { width: w, height: h } = mask;
  const kx = image.width / w;
  const ky = image.height / h;
  const data = new Uint8Array(mask.data);
  let before = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!data[p]) continue;
      before++;
      const at = sheetPoint(cam, layout, x + 0.5, y + 0.5);
      if (!at) continue;
      const [u, v] = at;
      if (u < 0 || v < 0 || u > layout.width || v > layout.height) continue;
      const c = pixel(image, (x + 0.5) * kx, (y + 0.5) * ky);
      if (!c) continue;
      const { neutral, brightness } = compare(c, paper);
      if (!neutral || brightness > PAPER_BRIGHTEST) continue;
      if (brightness >= PAPER_DARKEST || onMarker(layout, u, v)) data[p] = 0;
    }
  }
  const trimmed: Mask = { width: w, height: h, data };
  const { label, regions } = labelRegions(trimmed);
  const biggest = regions.reduce((best, r) => (r.size > (best?.size ?? 0) ? r : best), regions[0]);
  if (!biggest || biggest.size < before * LEAST_KEPT) return mask;
  return regionMask(trimmed, label, biggest.id);
}

/** `trimMat` for a frame placed by the live tracker: the camera is made at the mask's size. */
export function trimMatAt(mask: Mask, image: MatImage, place: MatPlace): Mask {
  const cam = matCamera(place.pose, place.focal, mask.width, mask.height);
  return trimMat(mask, image, cam, MAT_LAYOUTS[place.paper]);
}

/** A pixel on the sheet this far from the paper's tint (summed chromaticity difference) is surely not the mat. */
const NOT_MAT = 0.12;

/**
 * The mat difference: pixels inside `region` whose ray meets the sheet but whose color is
 * clearly not the paper's or the ink's (both neutral). They can only be the object (or its
 * colored reflection right beside it), so they fill in what the outline tool missed of a
 * colored object. A neutral object (white, grey, black) gives nothing here. `cam` is in the mat
 * frame at the mask's size; empty when the paper is not in view.
 */
export function matDifference(region: Mask, image: MatImage, cam: Camera, layout: MatLayout): Mask {
  const { width: w, height: h } = region;
  const data = new Uint8Array(w * h);
  const paper = paperColor(image, resizeCamera(cam, image.width, image.height), layout);
  if (!paper) return { width: w, height: h, data };
  const kx = image.width / w;
  const ky = image.height / h;
  const sp = paper[0] + paper[1] + paper[2];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!region.data[p]) continue;
      const at = sheetPoint(cam, layout, x + 0.5, y + 0.5);
      if (!at || at[0] < 0 || at[1] < 0 || at[0] > layout.width || at[1] > layout.height) continue;
      const c = pixel(image, (x + 0.5) * kx, (y + 0.5) * ky);
      if (!c) continue;
      const sc = c[0] + c[1] + c[2];
      if (sc < 1) continue;
      const diff =
        Math.abs(c[0] / sc - paper[0] / sp) + Math.abs(c[1] / sc - paper[1] / sp) + Math.abs(c[2] / sc - paper[2] / sp);
      if (diff >= NOT_MAT) data[p] = 1;
    }
  }
  return { width: w, height: h, data };
}

/** The union of two outlines of the same size, its biggest region kept with its holes filled. */
export function joinOutlines(a: Mask, b: Mask): Mask {
  const both: Mask = { ...a, data: a.data.map((v, i) => v | b.data[i]) };
  const { label, regions } = labelRegions(both);
  const biggest = regions.reduce((best, r) => (r.size > (best?.size ?? 0) ? r : best), regions[0]);
  return biggest ? regionMask(both, label, biggest.id) : both;
}

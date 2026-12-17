import type { Mask } from './hull';

/**
 * Separating the object from the background in each photo, around the salient-object model that
 * runs on the phone (U²-Net small, `public/models/`). This module holds the pure parts: the
 * model's input tensor and turning its output into a clean mask of the one object the user
 * walked around. Running the model is `phone-worker.ts`.
 */

/** Where the app serves the model (`public/models/`), so nothing is fetched from third parties. */
export const SEGMENT_MODEL_PATH = '/models/u2netp.onnx';

/** Side of the square image the model takes. */
export const MODEL_SIZE = 320;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/**
 * The model's input (1 × 3 × size × size, channels first) from a size × size RGBA image: scaled
 * by the image's brightest value, then normalized per channel, as the model was trained.
 */
export function modelInput(rgba: Uint8ClampedArray, size = MODEL_SIZE): Float32Array {
  const pixels = size * size;
  if (rgba.length !== pixels * 4) throw new Error('Image does not match the model size');
  let max = 1;
  for (let i = 0; i < rgba.length; i++) if (i % 4 !== 3 && rgba[i] > max) max = rgba[i];
  const out = new Float32Array(3 * pixels);
  for (let p = 0; p < pixels; p++) {
    for (let c = 0; c < 3; c++) out[c * pixels + p] = (rgba[p * 4 + c] / max - MEAN[c]) / STD[c];
  }
  return out;
}

/**
 * The mask (width × height) from the model's size × size saliency map: stretched to 0–1,
 * resampled, thresholded, then reduced to the one object in the middle (`keepCentralObject`).
 */
export function predictionToMask(
  prediction: Float32Array,
  width: number,
  height: number,
  size = MODEL_SIZE,
  threshold = 0.5,
): Mask {
  return keepCentralObject(predictionToBinary(prediction, width, height, size, threshold));
}

/**
 * Every salient pixel of the model's size × size saliency map, resampled to width × height:
 * the map is stretched to 0–1 and thresholded. Nothing is picked yet: several objects may show.
 */
export function predictionToBinary(
  prediction: Float32Array,
  width: number,
  height: number,
  size = MODEL_SIZE,
  threshold = 0.5,
): Mask {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < size * size; i++) {
    lo = Math.min(lo, prediction[i]);
    hi = Math.max(hi, prediction[i]);
  }
  const range = hi - lo;
  const data = new Uint8Array(width * height);
  if (range > 1e-6) {
    const at = (x: number, y: number) => (prediction[y * size + x] - lo) / range;
    for (let y = 0; y < height; y++) {
      const sy = Math.min(size - 1, Math.max(0, ((y + 0.5) * size) / height - 0.5));
      const y0 = Math.floor(sy);
      const y1 = Math.min(size - 1, y0 + 1);
      const fy = sy - y0;
      for (let x = 0; x < width; x++) {
        const sx = Math.min(size - 1, Math.max(0, ((x + 0.5) * size) / width - 0.5));
        const x0 = Math.floor(sx);
        const x1 = Math.min(size - 1, x0 + 1);
        const fx = sx - x0;
        const v = (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
        if (v >= threshold) data[y * width + x] = 1;
      }
    }
  }
  return { width, height, data };
}

/** One connected region of a mask (4-neighbours), with its size, center and bounding box in pixels. */
export interface Region {
  id: number;
  size: number;
  cx: number;
  cy: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Labels the connected regions of a mask: `label[p]` is the region id of pixel p, or −1. */
export function labelRegions(mask: Mask): { label: Int32Array; regions: Region[] } {
  const { width: w, height: h } = mask;
  const label = new Int32Array(w * h).fill(-1);
  const regions: Region[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask.data[start] || label[start] >= 0) continue;
    const region: Region = { id: regions.length, size: 0, cx: 0, cy: 0, x0: w, y0: h, x1: -1, y1: -1 };
    label[start] = region.id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w;
      const y = (p - x) / w;
      region.size++;
      region.cx += x;
      region.cy += y;
      region.x0 = Math.min(region.x0, x);
      region.y0 = Math.min(region.y0, y);
      region.x1 = Math.max(region.x1, x);
      region.y1 = Math.max(region.y1, y);
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
        if (q >= 0 && mask.data[q] && label[q] < 0) {
          label[q] = region.id;
          stack.push(q);
        }
      }
    }
    region.cx /= region.size;
    region.cy /= region.size;
    regions.push(region);
  }
  return { label, regions };
}

/**
 * The mask of one region, with its holes filled: background reachable from the border stays
 * background, the rest is a hole (the gap under a chair's seat seen from the side stays open,
 * since it reaches the outside through the background).
 */
export function regionMask(mask: Mask, label: Int32Array, id: number): Mask {
  const { width: w, height: h } = mask;
  const data = new Uint8Array(w * h);
  if (id < 0) return { width: w, height: h, data };
  for (let p = 0; p < data.length; p++) if (label[p] === id) data[p] = 1;
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) if (!data[y * w + x]) stack.push(y * w + x);
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) if (!data[y * w + x]) stack.push(y * w + x);
  while (stack.length) {
    const p = stack.pop()!;
    if (outside[p] || data[p]) continue;
    outside[p] = 1;
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - w);
    if (y < h - 1) stack.push(p + w);
  }
  for (let p = 0; p < data.length; p++) if (!outside[p]) data[p] = 1;
  return { width: w, height: h, data };
}

/**
 * Keeps the one region the user aimed at: of the connected regions, the one that is biggest and
 * nearest the middle of the photo; then fills its holes.
 */
export function keepCentralObject(mask: Mask): Mask {
  const { width: w, height: h } = mask;
  const diag = Math.hypot(w, h);
  const { label, regions } = labelRegions(mask);
  let best = { id: -1, score: 0 };
  for (const r of regions) {
    const off = Math.hypot(r.cx - (w - 1) / 2, r.cy - (h - 1) / 2) / (diag / 2);
    const score = r.size * Math.max(0.05, 1 - off);
    if (score > best.score) best = { id: r.id, score };
  }
  return regionMask(mask, label, best.id);
}

/** Share of the photo the object covers. */
export function maskShare(mask: Mask): number {
  let on = 0;
  for (const v of mask.data) on += v;
  return on / (mask.width * mask.height);
}

/** A mask worth using: the object was found, and it is neither a speck nor the whole photo. */
export const maskUsable = (mask: Mask) => {
  const share = maskShare(mask);
  return share >= 0.01 && share <= 0.9;
};

/** A mask resampled to width × height (nearest pixel). */
export function resizeMask(mask: Mask, width: number, height: number): Mask {
  if (mask.width === width && mask.height === height) return mask;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(mask.height - 1, Math.floor(((y + 0.5) * mask.height) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(mask.width - 1, Math.floor(((x + 0.5) * mask.width) / width));
      data[y * width + x] = mask.data[sy * mask.width + sx];
    }
  }
  return { width, height, data };
}

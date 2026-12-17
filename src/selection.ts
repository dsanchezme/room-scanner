import type { Mask } from './hull';
import { labelRegions, regionMask, type Region } from './segment';

/**
 * Choosing the object to scan by tapping it, and following it while the user walks around it.
 * Pure: the segmentation model runs elsewhere (`select-worker.ts`) and is passed in as a
 * function, so every rule here is unit tested.
 *
 * The salient-object model (U²-Net small) outlines whatever stands out in the image it is given;
 * it cannot be told which object is wanted. So the app gives it a crop around the tap, where the
 * tapped object is what stands out, and keeps the region under the finger. If that region fills
 * the crop up to its edges the object is bigger than the crop, and a wider one is tried. While
 * capturing, each new frame is cropped around where the object was last seen, and the region
 * that overlaps it most is kept: that is the tracking. Every photo's mask is kept with it, so
 * processing (on the phone or the PC) knows exactly which object was meant.
 *
 * Coordinates are shares of the frame (0–1 from the top left), so they hold for the preview,
 * the full-resolution photo and the masks alike, whatever their pixel sizes.
 */

export interface NormPoint {
  x: number;
  y: number;
}

/** A rectangle in shares of the frame. */
export interface NormRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The chosen object as it shows in one frame. */
export interface Target {
  /** Center of its pixels. */
  x: number;
  y: number;
  box: NormRect;
  /** Share of the frame it covers. */
  share: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Crops tried after a tap, as shares of the frame's longer side: snug first, then wider. */
export const TAP_CROPS = [0.45, 0.7, 1] as const;
/** The tracking crop is the target's box grown by this share of its size on every side. */
export const TRACK_MARGIN = 0.6;
/** Smallest tracking crop, as a share of the frame's longer side. */
export const MIN_TRACK_CROP = 0.35;
/** A region this close to the tap (share of the frame diagonal) still counts as tapped. */
export const TAP_REACH = 0.06;
/** A region must overlap the target's last box at least this much (intersection over union). */
export const MIN_TRACK_OVERLAP = 0.2;
/** Frames in a row without the target before it counts as lost. */
export const LOST_AFTER = 3;
/** Longer side of the masks kept while following the target in the preview. */
export const LIVE_MASK_SIDE = 160;
/** Longer side of the mask stored with each photo. */
export const SHOT_MASK_SIDE = 256;

/** Pixel size of a frame scaled so its longer side is `side`. */
export function fitSize(frame: Size, side: number): Size {
  const k = side / Math.max(frame.width, frame.height);
  return { width: Math.max(1, Math.round(frame.width * k)), height: Math.max(1, Math.round(frame.height * k)) };
}

/**
 * How a frame shown with `object-fit: cover` lands on the screen: frame pixels times `scale`,
 * shifted by the offsets (negative: that much of the frame is cut off).
 */
export function coverTransform(view: Size, frame: Size): { scale: number; offsetX: number; offsetY: number } {
  const scale = Math.max(view.width / frame.width, view.height / frame.height);
  return {
    scale,
    offsetX: (view.width - frame.width * scale) / 2,
    offsetY: (view.height - frame.height * scale) / 2,
  };
}

/** A point on the screen (CSS pixels) as a share of the frame shown under it, clamped inside. */
export function screenToFrame(screen: NormPoint, view: Size, frame: Size): NormPoint {
  const { scale, offsetX, offsetY } = coverTransform(view, frame);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return {
    x: clamp((screen.x - offsetX) / scale / frame.width),
    y: clamp((screen.y - offsetY) / scale / frame.height),
  };
}

/** A share of the frame as a point on the screen (CSS pixels). */
export function frameToScreen(point: NormPoint, view: Size, frame: Size): NormPoint {
  const { scale, offsetX, offsetY } = coverTransform(view, frame);
  return { x: offsetX + point.x * frame.width * scale, y: offsetY + point.y * frame.height * scale };
}

/**
 * A crop of `side` × `side` frame pixels, where `side` is a share of the frame's longer side,
 * centered on `center` as far as the frame allows (shifted inwards, never outside it).
 */
export function cropAround(center: NormPoint, side: number, frame: Size): NormRect {
  const px = side * Math.max(frame.width, frame.height);
  const w = Math.min(1, px / frame.width);
  const h = Math.min(1, px / frame.height);
  const place = (c: number, size: number) => Math.min(1 - size, Math.max(0, c - size / 2));
  return { x: place(center.x, w), y: place(center.y, h), w, h };
}

/** The crop that follows the target: its box with a margin, at least `MIN_TRACK_CROP`. */
export function trackingCrop(target: Target, frame: Size): NormRect {
  const long = Math.max(frame.width, frame.height);
  const boxSide = Math.max(target.box.w * frame.width, target.box.h * frame.height) / long;
  const side = Math.min(1, Math.max(MIN_TRACK_CROP, boxSide * (1 + 2 * TRACK_MARGIN)));
  return cropAround({ x: target.box.x + target.box.w / 2, y: target.box.y + target.box.h / 2 }, side, frame);
}

/** Pixel size of the mask a crop gives when the whole frame's mask is `frameMask` big. */
export function cropMaskSize(crop: NormRect, frameMask: Size): Size {
  return {
    width: Math.max(1, Math.round(crop.w * frameMask.width)),
    height: Math.max(1, Math.round(crop.h * frameMask.height)),
  };
}

/** A crop's mask placed in an empty mask of the whole frame (nearest pixel). */
export function placeInFrame(cropMask: Mask, crop: NormRect, frameMask: Size): Mask {
  const { width, height } = frameMask;
  const data = new Uint8Array(width * height);
  const x0 = Math.round(crop.x * width);
  const y0 = Math.round(crop.y * height);
  const cw = Math.max(1, Math.round(crop.w * width));
  const ch = Math.max(1, Math.round(crop.h * height));
  for (let y = 0; y < ch && y0 + y < height; y++) {
    const sy = Math.min(cropMask.height - 1, Math.floor(((y + 0.5) * cropMask.height) / ch));
    for (let x = 0; x < cw && x0 + x < width; x++) {
      const sx = Math.min(cropMask.width - 1, Math.floor(((x + 0.5) * cropMask.width) / cw));
      if (cropMask.data[sy * cropMask.width + sx]) data[(y0 + y) * width + x0 + x] = 1;
    }
  }
  return { width, height, data };
}

const regionBox = (r: Region, mask: Size): NormRect => ({
  x: r.x0 / mask.width,
  y: r.y0 / mask.height,
  w: (r.x1 + 1 - r.x0) / mask.width,
  h: (r.y1 + 1 - r.y0) / mask.height,
});

/** Intersection over union of two rectangles. */
export function overlap(a: NormRect, b: NormRect): number {
  const iw = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const ih = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = iw * ih;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * The region under the tapped point (holes filled), or the nearest one within `TAP_REACH` of
 * it; null when nothing stands out there.
 */
export function pickAt(mask: Mask, point: NormPoint): Mask | null {
  const { label, regions } = labelRegions(mask);
  if (!regions.length) return null;
  const px = Math.min(mask.width - 1, Math.floor(point.x * mask.width));
  const py = Math.min(mask.height - 1, Math.floor(point.y * mask.height));
  const under = label[py * mask.width + px];
  if (under >= 0) return regionMask(mask, label, under);
  // Nearest pixel of any region, measured in shares of the frame diagonal.
  let best = { id: -1, distance: Infinity };
  for (let p = 0; p < label.length; p++) {
    if (label[p] < 0) continue;
    const x = p % mask.width;
    const d = Math.hypot((x - px) / mask.width, ((p - x) / mask.width - py) / mask.height) / Math.SQRT2;
    if (d < best.distance) best = { id: label[p], distance: d };
  }
  return best.distance <= TAP_REACH ? regionMask(mask, label, best.id) : null;
}

/** The region that overlaps the target's last box most, or null when none overlaps enough. */
export function pickTracked(mask: Mask, previous: Target): Mask | null {
  const { label, regions } = labelRegions(mask);
  let best = { id: -1, score: MIN_TRACK_OVERLAP };
  for (const r of regions) {
    const score = overlap(regionBox(r, mask), previous.box);
    if (score >= best.score) best = { id: r.id, score };
  }
  return best.id >= 0 ? regionMask(mask, label, best.id) : null;
}

/** Where the object is in a mask of the whole frame; null when the mask is empty. */
export function targetOf(mask: Mask): Target | null {
  let count = 0;
  let sx = 0;
  let sy = 0;
  let x0 = mask.width;
  let y0 = mask.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (!mask.data[y * mask.width + x]) continue;
      count++;
      sx += x + 0.5;
      sy += y + 0.5;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  if (!count) return null;
  return {
    x: sx / count / mask.width,
    y: sy / count / mask.height,
    box: { x: x0 / mask.width, y: y0 / mask.height, w: (x1 + 1 - x0) / mask.width, h: (y1 + 1 - y0) / mask.height },
    share: count / (mask.width * mask.height),
  };
}

/**
 * Whether the object fills its crop out to two or more of the crop's sides that are not also
 * the frame's edges: it is likely bigger than the crop, so a wider crop should be tried.
 */
export function overflowsCrop(cropMask: Mask, crop: NormRect): boolean {
  const { width: w, height: h, data } = cropMask;
  const share = (count: number, of: number) => count / of > 0.1;
  let rows = [0, 0];
  let cols = [0, 0];
  for (let x = 0; x < w; x++) rows = [rows[0] + data[x], rows[1] + data[(h - 1) * w + x]];
  for (let y = 0; y < h; y++) cols = [cols[0] + data[y * w], cols[1] + data[y * w + w - 1]];
  const eps = 1e-6;
  const sides = [
    crop.y > eps && share(rows[0], w),
    crop.y + crop.h < 1 - eps && share(rows[1], w),
    crop.x > eps && share(cols[0], h),
    crop.x + crop.w < 1 - eps && share(cols[1], h),
  ];
  return sides.filter(Boolean).length >= 2;
}

/**
 * Runs the model on a crop and returns every salient pixel of it, as a mask of `size` pixels.
 * Supplied by the caller (`select-worker.ts` in the app, a fake in tests).
 */
export type SegmentCrop = (crop: NormRect, size: Size) => Promise<Mask>;

export interface Selection {
  /** The object alone, in a mask of the whole frame. */
  mask: Mask;
  target: Target;
}

/**
 * The object under a tap: tries the snug crop first and widens it while the object overflows
 * it. Null when nothing stands out under the finger, in any crop.
 */
export async function selectAt(
  point: NormPoint,
  frame: Size,
  segment: SegmentCrop,
  maskSide = LIVE_MASK_SIDE,
): Promise<Selection | null> {
  const frameMask = fitSize(frame, maskSide);
  let found: Selection | null = null;
  for (const side of TAP_CROPS) {
    const crop = cropAround(point, side, frame);
    const size = cropMaskSize(crop, frameMask);
    const salient = await segment(crop, size);
    const local: NormPoint = { x: (point.x - crop.x) / crop.w, y: (point.y - crop.y) / crop.h };
    const picked = pickAt(salient, local);
    if (picked) {
      const mask = placeInFrame(picked, crop, frameMask);
      const target = targetOf(mask);
      if (target) found = { mask, target };
      if (!overflowsCrop(picked, crop)) break;
    } else if (found) {
      break; // the wider crop lost the object: keep the snugger one
    }
    if (crop.w >= 1 && crop.h >= 1) break;
  }
  return found;
}

/** The object again in a new frame, near where it was; null when it is not there. */
export async function follow(
  previous: Target,
  frame: Size,
  segment: SegmentCrop,
  maskSide = LIVE_MASK_SIDE,
): Promise<Selection | null> {
  const frameMask = fitSize(frame, maskSide);
  const crop = trackingCrop(previous, frame);
  const salient = await segment(crop, cropMaskSize(crop, frameMask));
  const mask = placeInFrame(salient, crop, frameMask);
  const picked = pickTracked(mask, previous);
  const target = picked && targetOf(picked);
  return picked && target ? { mask: picked, target } : null;
}

/** Keeps the latest place of the chosen object, and notices when it has gone from view. */
export class TargetTracker {
  private misses = 0;

  constructor(public target: Target) {}

  /** Records the result of one look for the object. */
  update(found: Target | null) {
    if (found) {
      this.target = found;
      this.misses = 0;
    } else {
      this.misses++;
    }
  }

  /** The object has not been seen for `LOST_AFTER` frames in a row. */
  get lost() {
    return this.misses >= LOST_AFTER;
  }
}

/**
 * How far the object is from the middle of the frame: 0 in the middle, 1 at an edge (the
 * larger of the horizontal and vertical offsets).
 */
export function offCenter(target: Pick<Target, 'x' | 'y'>): number {
  return Math.max(Math.abs(target.x - 0.5), Math.abs(target.y - 0.5)) * 2;
}

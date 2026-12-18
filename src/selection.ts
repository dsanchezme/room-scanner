import { dilate, type Mask } from './hull';
import { erodedMask } from './features';
import { labelRegions, regionMask, type Region } from './segment';

/**
 * Choosing the object to scan by tapping it, and following it while the user walks around it
 * or turns it. Pure: the models run elsewhere (`outline-worker.ts`) and are passed in as
 * functions, so every rule here is unit tested.
 *
 * The outline model (MediaPipe MagicTouch) is told a point and outlines the object under it,
 * edges and all, in a fraction of a second. After a tap the region under the finger is kept.
 * While capturing, every new frame is outlined again at the object's deepest point in the last
 * frame (`innerPoint`: the middle of a chair's seat, not the gap between its legs), and the result
 * is kept if it overlaps where the object was: that is the tracking. Every photo's mask is kept
 * with it, so processing (on the phone or the PC) knows exactly which object was meant. Before
 * the tap, a small detector marks common objects in the preview (`hintBoxes`) so the user sees
 * what can be chosen.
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

/** A region this close to the tap (share of the frame diagonal) still counts as tapped. */
export const TAP_REACH = 0.06;
/** A region must overlap the target's last box at least this much (intersection over union). */
export const MIN_TRACK_OVERLAP = 0.2;
/** Frames in a row without the target before it counts as lost. */
export const LOST_AFTER = 3;
/** Longer side of the masks kept while following the target in the preview. */
export const LIVE_MASK_SIDE = 256;
/** Detector boxes covering more than this share of the frame are the scene, not an object. */
export const MAX_HINT_SHARE = 0.8;
/** Most boxes shown before the tap. */
export const MAX_HINTS = 6;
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
 * The point of a mask farthest from its edges (a chessboard distance transform), as a share of
 * the mask; null for an empty mask. Telling the outline model this point, rather than the center
 * of the pixels, keeps it on the object even when the object is hollow or curved.
 */
export function innerPoint(mask: Mask): NormPoint | null {
  const { width: w, height: h, data } = mask;
  const depth = new Int32Array(w * h);
  // Two passes: from the top left, then from the bottom right; edges of the frame count as edges.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!data[i]) continue;
      const up = y > 0 ? depth[i - w] : 0;
      const left = x > 0 ? depth[i - 1] : 0;
      const upLeft = y > 0 && x > 0 ? depth[i - w - 1] : 0;
      const upRight = y > 0 && x < w - 1 ? depth[i - w + 1] : 0;
      depth[i] = 1 + Math.min(up, left, upLeft, upRight);
    }
  }
  let best = -1;
  let at = -1;
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!data[i]) continue;
      const down = y < h - 1 ? depth[i + w] : 0;
      const right = x < w - 1 ? depth[i + 1] : 0;
      const downRight = y < h - 1 && x < w - 1 ? depth[i + w + 1] : 0;
      const downLeft = y < h - 1 && x > 0 ? depth[i + w - 1] : 0;
      depth[i] = Math.min(depth[i], 1 + Math.min(down, right, downRight, downLeft));
      if (depth[i] > best) {
        best = depth[i];
        at = i;
      }
    }
  }
  if (at < 0) return null;
  return { x: ((at % w) + 0.5) / w, y: (Math.floor(at / w) + 0.5) / h };
}

/**
 * Outlines the object at a point of a frame, as a mask of `size` pixels covering the whole
 * frame. Supplied by the caller (`outline-worker.ts` in the app, a fake in tests).
 */
export type OutlineAt = (point: NormPoint, size: Size) => Promise<Mask>;

export interface Selection {
  /** The object alone, in a mask of the whole frame. */
  mask: Mask;
  target: Target;
  /** Where to point the model at the object in the next frame (`innerPoint`). */
  anchor: NormPoint;
}

function selection(mask: Mask | null): Selection | null {
  const target = mask && targetOf(mask);
  const anchor = mask && innerPoint(mask);
  return mask && target && anchor ? { mask, target, anchor } : null;
}

/** The object under a tap; null when nothing is outlined under the finger. */
export async function selectAt(
  point: NormPoint,
  frame: Size,
  outline: OutlineAt,
  maskSide = LIVE_MASK_SIDE,
): Promise<Selection | null> {
  const mask = await outline(point, fitSize(frame, maskSide));
  return selection(pickAt(mask, point));
}

/**
 * The object again in a new frame: outlined at its last anchor, or at the middle of its last
 * box if that misses, and kept only where it overlaps where it was. Null when it is not there.
 */
export async function follow(
  previous: Pick<Selection, 'target' | 'anchor'>,
  frame: Size,
  outline: OutlineAt,
  maskSide = LIVE_MASK_SIDE,
): Promise<Selection | null> {
  const { box } = previous.target;
  const points = [previous.anchor, { x: box.x + box.w / 2, y: box.y + box.h / 2 }];
  for (const point of points) {
    const found = selection(pickTracked(await outline(point, fitSize(frame, maskSide)), previous.target));
    if (found) return found;
  }
  return null;
}

/** The detector's boxes worth showing before the tap: not the whole scene, the surest first. */
export function hintBoxes(boxes: readonly (NormRect & { score: number })[]): NormRect[] {
  return boxes
    .filter((b) => b.w * b.h <= MAX_HINT_SHARE)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_HINTS)
    .map(({ x, y, w, h }) => ({ x, y, w, h }));
}

/** Keeps the latest place of the chosen object, and notices when it has gone from view. */
export class TargetTracker {
  private misses = 0;

  constructor(public last: Pick<Selection, 'target' | 'anchor'>) {}

  get target(): Target {
    return this.last.target;
  }

  /** Records the result of one look for the object. */
  update(found: Pick<Selection, 'target' | 'anchor'> | null) {
    if (found) {
      this.last = found;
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

/**
 * A point's region larger than this many times the smallest region found took the surroundings
 * with the object (the table under it) [ESTIMATED].
 */
export const MAX_PART_GROWTH = 6;

/**
 * The object outlined from several points on it: the outline model often stops where two faces
 * of a plain object meet (the lit top of a box and its shaded side), so each point's region is
 * outlined and they are joined, with the cracks along the edges between them closed (one pixel).
 * Points off the frame are skipped, and a region far larger than the smallest one is left out.
 * Null when no point gives a region.
 */
export async function selectParts(
  points: readonly NormPoint[],
  frame: Size,
  outline: OutlineAt,
  maskSide = LIVE_MASK_SIDE,
): Promise<Selection | null> {
  const size = fitSize(frame, maskSide);
  const parts: Mask[] = [];
  for (const point of points) {
    if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) continue;
    const part = pickAt(await outline(point, size), point);
    if (part) parts.push(part);
  }
  if (!parts.length) return null;
  const area = (m: Mask) => m.data.reduce((n, v) => n + v, 0);
  const smallest = Math.min(...parts.map(area));
  const data = new Uint8Array(size.width * size.height);
  for (const part of parts) {
    if (area(part) > smallest * MAX_PART_GROWTH) continue;
    part.data.forEach((v, i) => v && (data[i] = 1));
  }
  const joined = { width: size.width, height: size.height, data };
  const closed = { ...joined, data: erodedMask(dilate(joined, 1), 1) };
  return selection(closed);
}

/**
 * A part of the frame around the object, to outline it from a closer picture: its box grown
 * `grow` times about its middle, made square in pixels, at least `minShare` of the frame's
 * shorter side, and kept inside the frame. Shares of the frame.
 */
export function cropAround(box: NormRect, frame: Size, grow = 2, minShare = 0.3): NormRect {
  const short = Math.min(frame.width, frame.height);
  const side = Math.min(short, Math.max(minShare * short, box.w * frame.width * grow, box.h * frame.height * grow));
  const w = side / frame.width;
  const h = side / frame.height;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return {
    x: Math.min(1 - w, Math.max(0, cx - w / 2)),
    y: Math.min(1 - h, Math.max(0, cy - h / 2)),
    w,
    h,
  };
}

/**
 * An `OutlineAt` over the whole frame that outlines only `crop` of it, from a picture of that part
 * (`outlineCrop`): the object fills more of the model's input, so its outline is finer. A point
 * outside the crop finds nothing; the crop's outline is put back in place in a mask of the frame.
 */
export function inCrop(outlineCrop: OutlineAt, crop: NormRect): OutlineAt {
  return async (point, size) => {
    const empty = { width: size.width, height: size.height, data: new Uint8Array(size.width * size.height) };
    const inside = { x: (point.x - crop.x) / crop.w, y: (point.y - crop.y) / crop.h };
    if (inside.x < 0 || inside.x > 1 || inside.y < 0 || inside.y > 1) return empty;
    const x0 = Math.round(crop.x * size.width);
    const y0 = Math.round(crop.y * size.height);
    const cw = Math.max(1, Math.min(size.width - x0, Math.round(crop.w * size.width)));
    const ch = Math.max(1, Math.min(size.height - y0, Math.round(crop.h * size.height)));
    const part = await outlineCrop(inside, { width: cw, height: ch });
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const v = part.data[Math.floor((y * part.height) / ch) * part.width + Math.floor((x * part.width) / cw)];
        if (v) empty.data[(y0 + y) * size.width + x0 + x] = 1;
      }
    }
    return empty;
  };
}

/**
 * Whether the object's box reaches an edge of the crop that is not an edge of the frame: then the
 * crop cut it, and it is outlined again from the whole frame.
 */
export function cutByCrop(box: NormRect, crop: NormRect, slack = 0.01): boolean {
  return (
    (crop.x > 0 && box.x <= crop.x + slack) ||
    (crop.y > 0 && box.y <= crop.y + slack) ||
    (crop.x + crop.w < 1 && box.x + box.w >= crop.x + crop.w - slack) ||
    (crop.y + crop.h < 1 && box.y + box.h >= crop.y + crop.h - slack)
  );
}

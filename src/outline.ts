import type { Mask } from './hull';
import { resizeMask } from './segment';
import type { NormRect, Size } from './selection';

/**
 * What the outline worker (`outline-worker.ts`) hands back, made into the app's own types. Pure.
 */

/** A box from the object detector, in shares of the frame, with its score (0–1). */
export interface DetectedBox extends NormRect {
  score: number;
}

/**
 * The value MagicTouch's category mask gives the object's pixels; everything else is 255.
 * (Checked on real photos: a tapped cup, cat, rocket and person.)
 */
export const OBJECT_CATEGORY = 0;

/** The model's category mask as the app's 0/1 mask of `size` pixels (nearest pixel). */
export function outlineFromCategories(
  categories: { width: number; height: number; data: Uint8Array },
  size: Size,
): Mask {
  const data = new Uint8Array(categories.width * categories.height);
  for (let i = 0; i < data.length; i++) data[i] = categories.data[i] === OBJECT_CATEGORY ? 1 : 0;
  return resizeMask({ width: categories.width, height: categories.height, data }, size.width, size.height);
}

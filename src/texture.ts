import { detectFeatures, PATCH, type GreyImage } from './features';
import type { Mask } from './hull';

/**
 * Does the object have enough detail to be scanned in the hand? Turning it in the hand, the
 * phone can only tell how far it turned from details on the object itself (`turntable.ts`), so a
 * plain object (a block of butter, a white cup) cannot be scanned that way. This looks at the
 * first photos and says so then, instead of after the user has turned the object 44 times. Pure.
 */

/** Longer side of the grey picture the details are counted in (the phone processing's size). */
export const TEXTURE_SIDE = 480;
/**
 * A corner counts only if it is a corner in absolute terms: the smaller eigenvalue of the grey
 * gradients' structure round it (mean over the patch, squared levels per pixel) at least this.
 * The corner finder keeps the strongest corners whatever their strength, and on a plain surface
 * those are noise, or the edge between two faces, which has one strong direction only.
 */
const MIN_CORNERNESS = 20;
/**
 * Fewest real details on the object for a photo to count as detailed [ESTIMATED: a printed
 * package of 1 cm blocks shows about 60 at arm's length, a plain block none]. Matching two
 * photos needs 10 agreeing pairs (`MIN_INLIERS`), and only part of the details survive a turn.
 */
export const MIN_DETAILS = 25;
/** Photos with an outline looked at before deciding. */
export const TEXTURE_PHOTOS = 3;

const HALF = (PATCH - 1) / 2;

/** The smaller eigenvalue of the gradients' structure tensor over the patch round (x, y), per pixel. */
export function cornerness(img: GreyImage, x: number, y: number): number {
  const { width: w, data } = img;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let n = 0;
  for (let dy = -HALF + 1; dy < HALF; dy++) {
    for (let dx = -HALF + 1; dx < HALF; dx++) {
      const p = (y + dy) * w + x + dx;
      const ix = (data[p + 1] - data[p - 1]) / 2;
      const iy = (data[p + w] - data[p - w]) / 2;
      sxx += ix * ix;
      syy += iy * iy;
      sxy += ix * iy;
      n++;
    }
  }
  sxx /= n;
  syy /= n;
  sxy /= n;
  const mean = (sxx + syy) / 2;
  return mean - Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
}

/** Real details (corners with contrast round them) on the object in one photo. `mask` has the picture's size. */
export function objectDetails(img: GreyImage, mask: Mask): number {
  return detectFeatures(img, mask).filter((f) => cornerness(img, f.x, f.y) >= MIN_CORNERNESS).length;
}

/**
 * The verdict once enough photos are looked at: 'plain' when most of them show too few details,
 * 'detailed' otherwise; null while fewer than `TEXTURE_PHOTOS` were looked at.
 */
export function textureVerdict(details: readonly number[]): 'plain' | 'detailed' | null {
  if (details.length < TEXTURE_PHOTOS) return null;
  const sorted = [...details].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] < MIN_DETAILS ? 'plain' : 'detailed';
}

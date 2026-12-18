import type { Mask } from './hull';
import { labelRegions, regionMask } from './segment';
import type { NormPoint } from './selection';

/**
 * Takes the user's hand out of an object's outline when it is scanned in the hand. The outline
 * tool often joins the fingers holding the object to it, and then the fingers become part of the
 * model. The hand's 21 points (MediaPipe Hand Landmarker) are drawn as thick bones and a filled
 * palm, and that region is taken out of the outline; holes left inside the object (a finger in
 * front of it) are filled again, so a finger never carves a hole through the object. Pure.
 */

/** The hand's bones, as pairs of its 21 points (MediaPipe's numbering: 0 wrist, 4 thumb tip, 8 index tip...). */
// prettier-ignore
export const HAND_BONES: readonly [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];
/** The palm's outline. */
const PALM = [0, 1, 5, 9, 13, 17];
/** Half a finger's width, as a share of the palm's length (wrist to the middle finger's base) [ESTIMATED]. */
const FINGER_HALF_WIDTH = 0.2;

const insidePolygon = (x: number, y: number, poly: readonly [number, number][]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Distance from (x, y) to the segment a–b. */
function toSegment(x: number, y: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length)) : 0;
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

/** Where the hands are in a `width × height` picture, from each hand's 21 points (shares of the picture). */
export function handRegion(hands: readonly (readonly NormPoint[])[], width: number, height: number): Mask {
  const data = new Uint8Array(width * height);
  for (const hand of hands) {
    if (hand.length < 21) continue;
    const pts = hand.map((p): [number, number] => [p.x * width, p.y * height]);
    const half = Math.max(1, FINGER_HALF_WIDTH * Math.hypot(pts[9][0] - pts[0][0], pts[9][1] - pts[0][1]));
    const palm = PALM.map((i) => pts[i]);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - half));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(...xs) + half));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) - half));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(...ys) + half));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        if (insidePolygon(px, py, palm) || HAND_BONES.some(([a, b]) => toSegment(px, py, pts[a], pts[b]) <= half)) {
          data[y * width + x] = 1;
        }
      }
    }
  }
  return { width, height, data };
}

/**
 * The outline without the hand: the hand's region taken out, the biggest region left kept, and
 * its holes filled. Returns the outline unchanged when no hand overlaps it, or when taking the
 * hand out would leave almost nothing (then the "hand" was more likely the object).
 */
export function withoutHand(mask: Mask, hand: Mask): Mask {
  const data = new Uint8Array(mask.data);
  let before = 0;
  let removed = 0;
  for (let p = 0; p < data.length; p++) {
    if (!data[p]) continue;
    before++;
    if (hand.data[p]) {
      data[p] = 0;
      removed++;
    }
  }
  if (!removed) return mask;
  const cut: Mask = { ...mask, data };
  const { label, regions } = labelRegions(cut);
  const biggest = regions.reduce((best, r) => (r.size > (best?.size ?? 0) ? r : best), regions[0]);
  if (!biggest || biggest.size < before * 0.25) return mask;
  return regionMask(cut, label, biggest.id);
}

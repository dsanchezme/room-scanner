import { AR } from './vendor/js-aruco2/aruco.js';
import { MARKER_DICTIONARY, type MatSighting } from './mat';

/**
 * Finding the scan mat's markers in an image, with js-aruco2 (MIT, a JavaScript port of ArUco,
 * kept in `vendor/js-aruco2`).
 * Runs anywhere: in a worker on the phone, or in Node for the tests. Thin on purpose: the
 * geometry is in `mat.ts`.
 */

/** Code bits a marker may differ by and still be read: few, so that a pattern is not misread as a marker. */
const MAX_HAMMING = 3;

let dictionary: { codeList: string[] } | null = null;

/** A marker's 6 × 6 code, row by row as printed: true where the cell is white. */
export function markerCode(id: number): boolean[] {
  dictionary ??= new AR.Dictionary(MARKER_DICTIONARY);
  const code = dictionary.codeList[id];
  if (!code) throw new Error(`No marker ${id} in ${MARKER_DICTIONARY}`);
  return [...code].map((bit) => bit === '1');
}

export interface RgbaLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export class MatDetector {
  private readonly detector = new AR.Detector({
    dictionaryName: MARKER_DICTIONARY,
    maxHammingDistance: MAX_HAMMING,
  });

  /**
   * The markers in an image. Corners are in the pixels of an image `scale` times larger (the
   * photo the image was shrunk from), on the continuous grid where pixel (i, j) covers
   * [i, i + 1) × [j, j + 1).
   */
  detect(image: RgbaLike, scale = 1): MatSighting[] {
    return this.detector.detect(image).map((marker) => {
      // The detector reports the outermost dark pixels' indices: their centers are half a
      // pixel inside the square's true edge, so each corner moves half a pixel outwards.
      const cx = marker.corners.reduce((s, c) => s + c.x, 0) / 4;
      const cy = marker.corners.reduce((s, c) => s + c.y, 0) / 4;
      return {
        id: marker.id,
        corners: marker.corners.map((c): [number, number] => {
          const x = c.x + 0.5 + Math.sign(c.x - cx) * 0.5;
          const y = c.y + 0.5 + Math.sign(c.y - cy) * 0.5;
          return [x * scale, y * scale];
        }),
      };
    });
  }
}

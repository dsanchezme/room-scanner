/**
 * Fast image metrics computed on a small grayscale thumbnail of the camera feed,
 * used to decide whether a frame is worth capturing. Runs entirely on the phone.
 */

export const THUMB_W = 96;
export const THUMB_H = 128;

export interface FrameStats {
  /** THUMB_W x THUMB_H luminance values in 0..1. */
  gray: Float32Array;
  /** Variance of the Laplacian, scaled by 1e4. Higher means sharper. */
  sharpness: number;
  /** Fraction of pixels on a noticeable edge (0..1). Low values mean blank walls or glass. */
  texture: number;
  /** Mean luminance (0..1). */
  brightness: number;
  /** Fraction of blown-out pixels (> 0.97), e.g. lamps or windows. */
  clipped: number;
}

const EDGE_GRADIENT_SQ = 0.004;
const CLIP_LEVEL = 0.97;

/** Computes frame statistics from raw RGBA pixels. Pure, so it can be unit tested. */
export function analyzePixels(rgba: Uint8ClampedArray, width: number, height: number): FrameStats {
  const n = width * height;
  if (rgba.length < n * 4) throw new RangeError('rgba buffer is smaller than width * height * 4');
  const gray = new Float32Array(n);
  let sum = 0;
  let clipped = 0;
  for (let i = 0; i < n; i++) {
    const g = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
    gray[i] = g;
    sum += g;
    if (g > CLIP_LEVEL) clipped++;
  }

  let lapSum = 0;
  let lapSq = 0;
  let edges = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = gray[i - 1] + gray[i + 1] + gray[i - width] + gray[i + width] - 4 * gray[i];
      lapSum += lap;
      lapSq += lap * lap;
      const gx = gray[i + 1] - gray[i - 1];
      const gy = gray[i + width] - gray[i - width];
      if (gx * gx + gy * gy > EDGE_GRADIENT_SQ) edges++;
      count++;
    }
  }
  const lapMean = count ? lapSum / count : 0;
  return {
    gray,
    sharpness: count ? (lapSq / count - lapMean * lapMean) * 1e4 : 0,
    texture: count ? edges / count : 0,
    brightness: n ? sum / n : 0,
    clipped: n ? clipped / n : 0,
  };
}

let canvasCtx: CanvasRenderingContext2D | null = null;

/** Downscales any drawable source (video, image, canvas) and analyzes it. */
export function analyze(source: CanvasImageSource): FrameStats {
  if (!canvasCtx) {
    const canvas = document.createElement('canvas');
    canvas.width = THUMB_W;
    canvas.height = THUMB_H;
    canvasCtx = canvas.getContext('2d', { willReadFrequently: true });
    if (!canvasCtx) throw new Error('2D canvas is not available');
  }
  canvasCtx.drawImage(source, 0, 0, THUMB_W, THUMB_H);
  return analyzePixels(canvasCtx.getImageData(0, 0, THUMB_W, THUMB_H).data, THUMB_W, THUMB_H);
}

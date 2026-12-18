/// <reference lib="webworker" />
import type { MatSighting } from './mat';
import { MatDetector } from './mat-detect';

/**
 * Finds the scan mat's markers off the page's main thread, so the camera preview stays smooth:
 * in preview frames (for the guidance) and in the photos just taken (for processing). Images are
 * shrunk first: markers are big and the detector's cost grows with the pixels. Nothing leaves the
 * device. Thin: the detector is `mat-detect.ts`, the geometry `mat.ts`.
 */

export interface MatRequest {
  id: number;
  /** A preview frame (handed over) or a stored photo. */
  source: ImageBitmap | Blob;
  /** Longer side the image is shrunk to before looking for markers. */
  maxSide: number;
}

export type MatResponse =
  | { id: number; type: 'sightings'; width: number; height: number; sightings: MatSighting[] }
  | { id: number; type: 'error'; message: string };

const detector = new MatDetector();
const post = (message: MatResponse) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(message);

async function find(request: MatRequest): Promise<MatResponse> {
  const bitmap = request.source instanceof Blob ? await createImageBitmap(request.source) : request.source;
  try {
    const { width, height } = bitmap;
    const k = Math.min(1, request.maxSide / Math.max(width, height));
    const w = Math.max(1, Math.round(width * k));
    const h = Math.max(1, Math.round(height * k));
    const canvas = new OffscreenCanvas(w, h);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('No 2D canvas in the worker');
    context.drawImage(bitmap, 0, 0, w, h);
    // Corners come back in the pixels of the full image.
    const sightings = detector.detect(context.getImageData(0, 0, w, h), width / w);
    return { id: request.id, type: 'sightings', width, height, sightings };
  } finally {
    bitmap.close();
  }
}

self.addEventListener('message', (event: MessageEvent<MatRequest>) => {
  find(event.data).then(post, (error: unknown) =>
    post({ id: event.data.id, type: 'error', message: error instanceof Error ? error.message : String(error) }),
  );
});

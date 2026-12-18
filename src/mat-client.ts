import type { MatSighting } from './mat';
import type { MatRequest, MatResponse } from './mat-worker';

/**
 * Longer side of preview frames searched for markers. At 640 px a slightly blurred frame from
 * 65 cm lost most markers in synthetic tests; at 1280 px they are still read from 80 cm, and the
 * search takes about 40 ms on a desktop core.
 */
export const PREVIEW_SIDE = 1280;
/** Longer side of photos searched for markers: corners to about a millimeter at arm's length. */
export const PHOTO_SIDE = 1600;

export interface FoundMarkers {
  width: number;
  height: number;
  sightings: MatSighting[];
}

/**
 * The page's side of `mat-worker.ts`: each request becomes a promise. `busy` tells the capture
 * screen when it can send the next preview frame without queueing behind the photos. Thin.
 */
export class MatFinder {
  private readonly worker = new Worker(new URL('./mat-worker.ts', import.meta.url), { type: 'module' });
  private readonly pending = new Map<number, { resolve: (found: FoundMarkers) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  constructor() {
    this.worker.addEventListener('message', (event: MessageEvent<MatResponse>) => {
      const message = event.data;
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      if (message.type === 'error') waiting.reject(new Error(message.message));
      else waiting.resolve({ width: message.width, height: message.height, sightings: message.sightings });
    });
    this.worker.addEventListener('error', (event) => {
      for (const waiting of this.pending.values()) waiting.reject(new Error(event.message));
      this.pending.clear();
    });
  }

  get busy() {
    return this.pending.size > 0;
  }

  /** Markers in a preview frame (handed over to the worker) or a photo. */
  find(source: ImageBitmap | Blob, maxSide: number): Promise<FoundMarkers> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const request: MatRequest = { id, source, maxSide };
      this.worker.postMessage(request, source instanceof ImageBitmap ? [source] : []);
    });
  }

  stop() {
    this.worker.terminate();
    for (const waiting of this.pending.values()) waiting.reject(new Error('Stopped'));
    this.pending.clear();
  }
}

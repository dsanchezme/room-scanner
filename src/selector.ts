import type { Mask } from './hull';
import { SEGMENT_MODEL_PATH } from './segment';
import type { SelectRequest, SelectResponse } from './select-worker';
import type { NormRect, SegmentCrop, Size } from './selection';

/**
 * The page's side of `select-worker.ts`: loads the model once and turns each request into a
 * promise. One request runs at a time in the worker; `busy` tells the capture screen when it can
 * send the next preview frame without queueing behind the photos' masks. Thin.
 */
export class Selector {
  private readonly worker = new Worker(new URL('./select-worker.ts', import.meta.url), { type: 'module' });
  private readonly pending = new Map<number, { resolve: (mask: Mask) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  readonly ready: Promise<void>;

  constructor() {
    this.ready = new Promise((resolve, reject) => {
      this.worker.addEventListener('message', (event: MessageEvent<SelectResponse>) => {
        const message = event.data;
        if (message.type === 'ready') return resolve();
        if (message.type === 'error' && message.id == null) return reject(new Error(message.message));
        const waiting = this.pending.get(message.id!);
        if (!waiting) return;
        this.pending.delete(message.id!);
        if (message.type === 'mask')
          waiting.resolve({ width: message.width, height: message.height, data: message.data });
        else waiting.reject(new Error(message.message));
      });
      this.worker.addEventListener('error', (event) => reject(new Error(event.message)));
    });
    this.ready.catch(() => undefined); // reported to whoever awaits it
    this.send({ type: 'load', modelUrl: new URL(SEGMENT_MODEL_PATH, location.href).href });
  }

  /** Requests still running in the worker. */
  get busy() {
    return this.pending.size > 0;
  }

  /** A `SegmentCrop` over one frame or photo; a frame (ImageBitmap) is handed over to the worker. */
  over(source: ImageBitmap | Blob): SegmentCrop {
    return (crop: NormRect, size: Size) => {
      const id = this.nextId++;
      // An ImageBitmap can be sent once; later crops of the same frame need their own copy.
      const own = source instanceof Blob ? source : createImageBitmap(source);
      return Promise.resolve(own).then(
        (copy) =>
          new Promise<Mask>((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.send({ type: 'segment', id, source: copy, crop, size }, copy instanceof ImageBitmap ? [copy] : []);
          }),
      );
    };
  }

  stop() {
    this.worker.terminate();
    for (const { reject } of this.pending.values()) reject(new Error('Stopped'));
    this.pending.clear();
  }

  private send(request: SelectRequest, transfer: Transferable[] = []) {
    this.worker.postMessage(request, transfer);
  }
}

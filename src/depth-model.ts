import type { DepthReply, DepthRequest } from './depth-worker';
import type { ValueMap } from './photo-depth';

/**
 * The depth model for the page: downloads its parts once (the service worker keeps them, see
 * `vite.config.ts`), checks the joined file, and runs pictures in `depth-worker.ts`. Thin.
 */

/** The model's parts, in order, served by the app itself. */
const PARTS = ['/models/depth-anything-v2-small-uint8.part0', '/models/depth-anything-v2-small-uint8.part1'];
/** The joined model's size and SHA-256 (`public/models/NOTICE.md`). */
export const MODEL_BYTES = 27_258_801;
const SHA256 = 'fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d';

export class DepthModel {
  private nextId = 0;
  private readonly waiting = new Map<
    number,
    { resolve: (r: { map: ValueMap; seconds: number }) => void; reject: (e: Error) => void }
  >();

  private constructor(private readonly worker: Worker) {
    worker.onmessage = (event: MessageEvent<DepthReply>) => {
      const message = event.data;
      if (message.type === 'map') {
        this.waiting.get(message.id)?.resolve({
          map: { data: message.data, width: message.width, height: message.height },
          seconds: message.seconds,
        });
        this.waiting.delete(message.id);
      } else if (message.type === 'error' && message.id !== undefined) {
        this.waiting.get(message.id)?.reject(new Error(message.message));
        this.waiting.delete(message.id);
      }
    };
  }

  /** Downloads (or reads from the cache) and loads the model; `progress` gets the bytes so far. */
  static async load(progress: (bytes: number, total: number) => void): Promise<DepthModel> {
    const joined = new Uint8Array(MODEL_BYTES);
    let offset = 0;
    for (const url of PARTS) {
      const response = await fetch(url);
      if (!response.ok || !response.body)
        throw new Error(`The depth model could not be downloaded (${response.status})`);
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > MODEL_BYTES) throw new Error('The depth model is larger than expected');
        joined.set(value, offset);
        offset += value.length;
        progress(offset, MODEL_BYTES);
      }
    }
    if (offset !== MODEL_BYTES || (await sha256(joined)) !== SHA256) throw new Error('The depth model is damaged');
    const worker = new Worker(new URL('./depth-worker.ts', import.meta.url), { type: 'module' });
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<DepthReply>) =>
        event.data.type === 'ready'
          ? resolve()
          : reject(new Error(event.data.type === 'error' ? event.data.message : 'Unexpected reply'));
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage({ type: 'load', model: joined.buffer } satisfies DepthRequest, [joined.buffer]);
    }).catch((error: unknown) => {
      worker.terminate();
      throw error;
    });
    return new DepthModel(worker);
  }

  /** The model's map of an RGBA picture (its size should be `PHOTO_DEPTH`'s), and how long it took. */
  run(pixels: Uint8ClampedArray, width: number, height: number): Promise<{ map: ValueMap; seconds: number }> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'run', id, pixels, width, height } satisfies DepthRequest);
    });
  }

  release() {
    this.worker.terminate();
    for (const { reject } of this.waiting.values()) reject(new Error('The depth model was closed'));
    this.waiting.clear();
  }
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

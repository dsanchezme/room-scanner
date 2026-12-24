import type { MultiViewMaps, MultiViewReply, MultiViewRequest } from './multi-view-worker';

/**
 * Depth Anything 3 for the PC browser test (`views/multi-view-test.ts`): downloads the chosen
 * size once from Hugging Face, checks it, keeps it in this browser, and runs it in
 * `multi-view-worker.ts`. Thin.
 *
 * Why not served by the app, like its other models: they are 105 and 412 MB, over what a static
 * site's repository should hold, for a test few people run. The address names an exact revision
 * and each file's SHA-256 is checked, so what runs is what was reviewed. Only the download goes
 * out; no photo does.
 */

interface ModelFile {
  path: string;
  bytes: number;
  sha256: string;
}

interface ModelSpec {
  /** Repository and exact revision on Hugging Face (ONNX exports, Apache-2.0). */
  base: string;
  graph: ModelFile;
  weights: ModelFile;
}

/** The weights' name inside the graph. */
const WEIGHTS_NAME = 'model.onnx_data';
const CACHE = 'multi-view-models';

export const MULTI_VIEW_MODELS = {
  small: {
    base: 'https://huggingface.co/onnx-community/depth-anything-v3-small/resolve/0b6a7f3bf5595f9950b91389e0da3a0de130324c/onnx/',
    graph: {
      path: 'model.onnx',
      bytes: 640_691,
      sha256: '396008798244a074297fd88e450433b1357fc687f534939375c804ded86e7b2a',
    },
    weights: {
      path: WEIGHTS_NAME,
      bytes: 104_702_464,
      sha256: '802bb24741e67f5bb2b369fc64d40afe11439cc895d676d658d65cfb75c9860f',
    },
  },
  base: {
    base: 'https://huggingface.co/onnx-community/depth-anything-v3-base/resolve/c56b234c94b459a116d5dc782edf4f2db5889276/onnx/',
    graph: {
      path: 'model.onnx',
      bytes: 646_912,
      sha256: 'd9e7775d8b0340ce9416cfdb4356651ef72abab75eb1485f0aeefa352d78255c',
    },
    weights: {
      path: WEIGHTS_NAME,
      bytes: 412_068_352,
      sha256: '09de4dcff3fefe48b04fedbf146151f3339e6115416a72bf9b36dee3aafd03bd',
    },
  },
} as const satisfies Record<string, ModelSpec>;

export type MultiViewModelName = keyof typeof MULTI_VIEW_MODELS;

/** What this browser lacks to run the model, or null when it can. */
export async function multiViewMissing(): Promise<'webgpu' | 'jspi' | null> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!(await gpu?.requestAdapter().catch(() => null))) return 'webgpu';
  return 'Suspending' in WebAssembly ? null : 'jspi';
}

/** Deletes the downloaded models from this browser; false when there were none. */
export const forgetMultiViewModels = () => caches.delete(CACHE);

export class MultiViewModel {
  private constructor(private readonly worker: Worker) {}

  /** Downloads (or reads from this browser) and loads a model; `progress` gets the bytes so far. */
  static async load(
    name: MultiViewModelName,
    progress: (bytes: number, total: number) => void,
  ): Promise<MultiViewModel> {
    const { base, graph, weights } = MULTI_VIEW_MODELS[name];
    const total = graph.bytes + weights.bytes;
    const graphBytes = await fileOf(base, graph, (n) => progress(n, total));
    const weightBytes = await fileOf(base, weights, (n) => progress(graph.bytes + n, total));
    const model = new MultiViewModel(
      new Worker(new URL('./multi-view-worker.ts', import.meta.url), { type: 'module' }),
    );
    try {
      await model.ask({ type: 'load', graph: graphBytes, weights: weightBytes, weightsName: WEIGHTS_NAME }, [
        graphBytes,
        weightBytes,
      ]);
    } catch (error) {
      model.release();
      throw error;
    }
    return model;
  }

  /** The maps of `count` pictures, normalized planes of R, G and B one picture after the other. */
  async run(pictures: Float32Array<ArrayBuffer>, count: number, width: number, height: number): Promise<MultiViewMaps> {
    const answer = await this.ask({ type: 'run', pictures, count, width, height }, [pictures.buffer]);
    if (answer.type !== 'maps') throw new Error('Unexpected reply');
    return answer;
  }

  release() {
    this.worker.terminate();
  }

  /** One request at a time: the caller waits for each answer. */
  private ask(request: MultiViewRequest, transfer: Transferable[]): Promise<MultiViewReply> {
    return new Promise((resolve, reject) => {
      this.worker.onmessage = (event: MessageEvent<MultiViewReply>) =>
        event.data.type === 'error' ? reject(new Error(event.data.message)) : resolve(event.data);
      this.worker.onerror = (event) => reject(new Error(event.message));
      this.worker.postMessage(request, transfer);
    });
  }
}

/** A model file, from this browser's cache or the network, with its size and SHA-256 checked. */
async function fileOf(base: string, file: ModelFile, progress: (bytes: number) => void): Promise<ArrayBuffer> {
  const url = base + file.path;
  const cache = await caches.open(CACHE).catch(() => null); // e.g. private windows: downloaded each time
  const kept = await cache?.match(url);
  const response = kept ?? (await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }));
  if (!response.ok || !response.body) throw new Error(`The model could not be downloaded (${response.status})`);
  const bytes = new Uint8Array(file.bytes);
  let offset = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > file.bytes) throw new Error('The model is larger than expected');
    bytes.set(value, offset);
    offset += value.length;
    progress(offset);
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (offset !== file.bytes || sha256 !== file.sha256) {
    await cache?.delete(url);
    throw new Error('The model is damaged');
  }
  // A full disk only means downloading it again next time.
  if (!kept) await cache?.put(url, new Response(bytes)).catch((e) => console.warn('Model not kept', e));
  return bytes.buffer;
}

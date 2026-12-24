/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/jspi';

/**
 * Runs the multi-view depth model (Depth Anything 3) on the PC's graphics card through WebGPU,
 * off the page's main thread. Thin: what its maps mean is worked out in `multi-view.ts`. Nothing
 * leaves the computer.
 *
 * ONNX Runtime's JSPI build is used because its WebAssembly (18 MB) fits Cloudflare Pages' 25 MiB
 * limit per file; the usual WebGPU build's (29 MB) does not. It needs Chrome or Edge 137 or later.
 */

export type MultiViewRequest =
  | { type: 'load'; graph: ArrayBuffer; weights: ArrayBuffer; weightsName: string }
  | { type: 'run'; pictures: Float32Array; count: number; width: number; height: number };

export interface MultiViewMaps {
  /** Every photo's depth, one after the other, in the group's own scale. */
  depth: Float32Array;
  confidence: Float32Array;
}

export type MultiViewReply =
  { type: 'ready' } | ({ type: 'maps' } & MultiViewMaps) | { type: 'error'; message: string };

let session: ort.InferenceSession | null = null;

const reply = (message: MultiViewReply, transfer: Transferable[] = []) => self.postMessage(message, transfer);

self.onmessage = async (event: MessageEvent<MultiViewRequest>) => {
  const request = event.data;
  try {
    if (request.type === 'load') {
      ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which Google sign-in does not allow
      session = await ort.InferenceSession.create(new Uint8Array(request.graph), {
        executionProviders: ['webgpu'],
        externalData: [{ path: request.weightsName, data: new Uint8Array(request.weights) }],
      });
      reply({ type: 'ready' });
      return;
    }
    if (!session) throw new Error('The model is not loaded');
    const { pictures, count, width, height } = request;
    const input = new ort.Tensor('float32', pictures, [1, count, 3, height, width]);
    const outputs = await session.run({ pixel_values: input });
    const copy = (name: string) => new Float32Array(outputs[name].data as Float32Array);
    const maps = { depth: copy('predicted_depth'), confidence: copy('confidence') };
    reply({ type: 'maps', ...maps }, [maps.depth.buffer, maps.confidence.buffer]);
  } catch (error) {
    reply({ type: 'error', message: String(error) });
  }
};

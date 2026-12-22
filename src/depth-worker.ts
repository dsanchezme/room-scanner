/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import { modelInput } from './photo-depth';

/**
 * Runs the depth model (Depth Anything V2 Small, `public/models/`) off the page's main thread, so
 * the AR session keeps drawing while a picture takes seconds. Thin: it only turns pixels into the
 * model's map; the meters come from `photo-depth.ts`. Nothing leaves the device.
 */

export type DepthRequest =
  | { type: 'load'; model: ArrayBuffer }
  | { type: 'run'; id: number; pixels: Uint8ClampedArray; width: number; height: number };

export type DepthReply =
  | { type: 'ready' }
  | { type: 'map'; id: number; data: Float32Array; width: number; height: number; seconds: number }
  | { type: 'error'; id?: number; message: string };

let session: ort.InferenceSession | null = null;

const reply = (message: DepthReply, transfer: Transferable[] = []) => self.postMessage(message, transfer);

self.onmessage = async (event: MessageEvent<DepthRequest>) => {
  const request = event.data;
  try {
    if (request.type === 'load') {
      ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which Google sign-in does not allow
      session = await ort.InferenceSession.create(new Uint8Array(request.model), { executionProviders: ['wasm'] });
      reply({ type: 'ready' });
      return;
    }
    if (!session) throw new Error('The depth model is not loaded');
    const start = performance.now();
    const { pixels, width, height } = request;
    const input = new ort.Tensor('float32', modelInput(pixels, width, height), [1, 3, height, width]);
    const outputs = await session.run({ [session.inputNames[0]]: input });
    const output = outputs[session.outputNames[0]];
    const [mapHeight, mapWidth] = output.dims.slice(-2);
    const data = new Float32Array(output.data as Float32Array);
    reply(
      {
        type: 'map',
        id: request.id,
        data,
        width: mapWidth,
        height: mapHeight,
        seconds: (performance.now() - start) / 1000,
      },
      [data.buffer],
    );
  } catch (error) {
    reply({ type: 'error', id: request.type === 'run' ? request.id : undefined, message: String(error) });
  }
};

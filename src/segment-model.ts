import * as ort from 'onnxruntime-web/wasm';
import { MODEL_SIZE, modelInput } from './segment';

/**
 * The salient-object model (U²-Net small, `public/models/`) in ONNX Runtime Web, shared by the
 * workers that run it: `select-worker.ts` (choosing and following the object while capturing)
 * and `phone-worker.ts` (processing on the phone). Thin: the pre- and post-processing is pure,
 * in `segment.ts`. Nothing leaves the device.
 */

export class SegmentModel {
  private constructor(private readonly session: ort.InferenceSession) {}

  static async load(url: string): Promise<SegmentModel> {
    ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which Google sign-in does not allow
    return new SegmentModel(await ort.InferenceSession.create(url, { executionProviders: ['wasm'] }));
  }

  /** The saliency map (MODEL_SIZE × MODEL_SIZE) of an image of that size. */
  async saliency(rgba: Uint8ClampedArray): Promise<Float32Array> {
    const input = new ort.Tensor('float32', modelInput(rgba), [1, 3, MODEL_SIZE, MODEL_SIZE]);
    const outputs = await this.session.run({ [this.session.inputNames[0]]: input });
    return outputs[this.session.outputNames[0]].data as Float32Array;
  }

  release() {
    return this.session.release();
  }
}

/** Pixels of a part of an image (`sx`… in its pixels), resized to width × height. */
export async function pixelsOf(
  source: ImageBitmap,
  rect: { sx: number; sy: number; sw: number; sh: number },
  width: number,
  height: number,
): Promise<Uint8ClampedArray> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('No 2D canvas in this worker');
  context.drawImage(source, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, width, height);
  return context.getImageData(0, 0, width, height).data;
}

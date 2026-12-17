/// <reference lib="webworker" />
import { SegmentModel, pixelsOf } from './segment-model';
import { MODEL_SIZE, predictionToBinary } from './segment';
import type { NormRect, Size } from './selection';

/**
 * Runs the segmentation model for the capture screen, off the main thread so the preview stays
 * smooth: one crop of a frame (a live preview frame or a photo just taken) in, every salient
 * pixel of that crop out. Which region is the chosen object is decided on the page, by the pure
 * rules of `selection.ts`. Thin.
 */

export type SelectRequest =
  | { type: 'load'; modelUrl: string }
  | { type: 'segment'; id: number; source: ImageBitmap | Blob; crop: NormRect; size: Size };

export type SelectResponse =
  | { type: 'ready' }
  | { type: 'mask'; id: number; width: number; height: number; data: Uint8Array }
  | { type: 'error'; id: number | null; message: string };

const post = (message: SelectResponse, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message, transfer);

let model: Promise<SegmentModel> | null = null;

async function segment(request: Extract<SelectRequest, { type: 'segment' }>) {
  if (!model) throw new Error('The model is not loaded');
  const bitmap = request.source instanceof Blob ? await createImageBitmap(request.source) : request.source;
  try {
    const { crop } = request;
    const rect = {
      sx: crop.x * bitmap.width,
      sy: crop.y * bitmap.height,
      sw: Math.max(1, crop.w * bitmap.width),
      sh: Math.max(1, crop.h * bitmap.height),
    };
    const saliency = await (await model).saliency(await pixelsOf(bitmap, rect, MODEL_SIZE, MODEL_SIZE));
    const mask = predictionToBinary(saliency, request.size.width, request.size.height);
    post({ type: 'mask', id: request.id, ...mask }, [mask.data.buffer]);
  } finally {
    bitmap.close();
  }
}

self.addEventListener('message', (event: MessageEvent<SelectRequest>) => {
  const request = event.data;
  if (request.type === 'load') {
    model ??= SegmentModel.load(request.modelUrl);
    model.then(
      () => post({ type: 'ready' }),
      (error: unknown) => {
        model = null;
        post({ type: 'error', id: null, message: error instanceof Error ? error.message : String(error) });
      },
    );
    return;
  }
  segment(request).catch((error: unknown) =>
    post({ type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) }),
  );
});

/// <reference lib="webworker" />
import { InteractiveSegmenter, ObjectDetector } from '@mediapipe/tasks-vision';
import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import type { Mask } from './hull';
import type { MatPlace } from './mat';
import { trimMatAt } from './mat-mask';
import { outlineFromCategories, type DetectedBox } from './outline';
import type { NormPoint, Size } from './selection';

/**
 * Runs the capture screen's models off the main thread so the preview stays smooth: the outline
 * model (MediaPipe MagicTouch: a point in, the object under it out) and a small object detector
 * (EfficientDet-Lite0) that marks common objects before the user taps. Both are files served by
 * the app itself (`public/models/`), run on the CPU in WebAssembly, and see only the frames they
 * are given: nothing leaves the device. Thin: the rules are in `outline.ts` and `selection.ts`.
 */

export type OutlineRequest =
  | { type: 'load'; outlineModelUrl: string; detectorModelUrl: string }
  | {
      type: 'outline';
      id: number;
      source: ImageBitmap | Blob;
      point: NormPoint;
      size: Size;
      /** On the scan mat: where the frame was taken from, so the sheet is taken out of the outline. */
      mat?: MatPlace;
    }
  | { type: 'detect'; id: number; source: ImageBitmap };

export type OutlineResponse =
  | { type: 'ready' }
  | { type: 'mask'; id: number; width: number; height: number; data: Uint8Array }
  | { type: 'boxes'; id: number; boxes: DetectedBox[] }
  | { type: 'error'; id: number | null; message: string };

/** Detector boxes below this score are not shown. */
const MIN_DETECTION_SCORE = 0.35;

type WasmFileset = Parameters<typeof InteractiveSegmenter.createFromOptions>[0];

const post = (message: OutlineResponse, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message, transfer);

interface Models {
  outline: InteractiveSegmenter;
  detector: ObjectDetector;
}
let models: Promise<Models> | null = null;

/**
 * MediaPipe's module build registers its loader as `globalThis.ModuleFactory` when imported, and
 * takes it away once a task is made; the second task needs it set again.
 */
async function fileset(): Promise<WasmFileset> {
  const loader = new URL(wasmLoaderUrl, self.location.href).href;
  const module = (await import(/* @vite-ignore */ loader)) as { default: unknown };
  (globalThis as { ModuleFactory?: unknown }).ModuleFactory = module.default;
  return { wasmLoaderPath: loader, wasmBinaryPath: new URL(wasmBinaryUrl, self.location.href).href };
}

async function load(request: Extract<OutlineRequest, { type: 'load' }>): Promise<Models> {
  const outline = await InteractiveSegmenter.createFromOptions(await fileset(), {
    baseOptions: { modelAssetPath: request.outlineModelUrl, delegate: 'CPU' },
    outputCategoryMask: true,
    outputConfidenceMasks: false,
  });
  const detector = await ObjectDetector.createFromOptions(await fileset(), {
    baseOptions: { modelAssetPath: request.detectorModelUrl, delegate: 'CPU' },
    scoreThreshold: MIN_DETECTION_SCORE,
    runningMode: 'IMAGE',
  });
  return { outline, detector };
}

async function outline(request: Extract<OutlineRequest, { type: 'outline' }>) {
  const { outline } = await models!;
  const bitmap = request.source instanceof Blob ? await createImageBitmap(request.source) : request.source;
  try {
    // The masks live only during the callback, so they are copied out there.
    const masks: Mask[] = [];
    outline.segment(bitmap, { keypoint: request.point }, (result) => {
      const categories = result.categoryMask;
      if (!categories) return;
      masks.push(
        outlineFromCategories(
          { width: categories.width, height: categories.height, data: categories.getAsUint8Array() },
          request.size,
        ),
      );
    });
    if (!masks.length) throw new Error('The outline model gave no mask');
    const mask = request.mat ? trimMatAt(masks[0], pixels(bitmap, masks[0]), request.mat) : masks[0];
    const { width, height, data } = mask;
    post({ type: 'mask', id: request.id, width, height, data }, [data.buffer]);
  } finally {
    bitmap.close();
  }
}

/** The frame's colors at the mask's size. */
function pixels(bitmap: ImageBitmap, size: Size) {
  const canvas = new OffscreenCanvas(size.width, size.height);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  return context.getImageData(0, 0, size.width, size.height);
}

async function detect(request: Extract<OutlineRequest, { type: 'detect' }>) {
  const { detector } = await models!;
  const { width, height } = request.source;
  try {
    const result = detector.detect(request.source);
    const boxes = result.detections.flatMap((d) =>
      d.boundingBox
        ? [
            {
              x: d.boundingBox.originX / width,
              y: d.boundingBox.originY / height,
              w: d.boundingBox.width / width,
              h: d.boundingBox.height / height,
              score: d.categories[0]?.score ?? 0,
            },
          ]
        : [],
    );
    post({ type: 'boxes', id: request.id, boxes });
  } finally {
    request.source.close();
  }
}

self.addEventListener('message', (event: MessageEvent<OutlineRequest>) => {
  const request = event.data;
  if (request.type === 'load') {
    models ??= load(request);
    models.then(
      () => post({ type: 'ready' }),
      (error: unknown) => {
        models = null;
        post({ type: 'error', id: null, message: error instanceof Error ? error.message : String(error) });
      },
    );
    return;
  }
  const run = request.type === 'outline' ? outline(request) : detect(request);
  run.catch((error: unknown) =>
    post({ type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) }),
  );
});

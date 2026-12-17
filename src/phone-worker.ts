/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import type { ModelResult } from './model-format';
import type { TapeMeasure } from './scale';
import { buildObjectModel, PhoneProcessError, type PhoneShot, type PhoneStep, type RgbaImage } from './phone-object';
import { MODEL_SIZE, modelInput, predictionToMask } from './segment';

/**
 * Processing a scanned object on the phone, off the page's main thread so the app stays
 * responsive. Decodes the photos, cuts the object out of each one with the segmentation model
 * (ONNX Runtime Web, WebAssembly, served by the app itself), then hands everything to
 * `buildObjectModel`. Nothing leaves the device. Thin: the logic is in the pure modules.
 */

export interface PhoneJobShot {
  blob: Blob;
  headingDeg: number | null;
  pitchDeg: number | null;
  spot: number;
}

export interface PhoneJob {
  roomId: string;
  roomName: string;
  floor: string;
  measures: TapeMeasure[];
  shots: PhoneJobShot[];
  /** URL of the segmentation model (`public/models/`). */
  modelUrl: string;
  generator: string;
  engineVersion: string;
}

export type PhoneWorkerMessage =
  | { type: 'progress'; step: PhoneStep | 'segment'; fraction: number }
  | { type: 'done'; glb: Uint8Array; result: ModelResult }
  | { type: 'error'; code: string; message: string };

/** Longer side of the photos used for colors, and of the masks used for the shape. */
const COLOR_SIDE = 384;
const MASK_SIDE = 192;

const post = (message: PhoneWorkerMessage, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message, transfer);

async function pixels(blob: Blob, width: number, height: number): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' });
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('No 2D canvas in this worker');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, width, height).data;
}

/** Fits a width × height photo into a box whose longer side is `side`. */
function fit(width: number, height: number, side: number): { width: number; height: number } {
  const k = side / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

async function run(job: PhoneJob) {
  const located = job.shots.filter(
    (s): s is PhoneJobShot & { headingDeg: number; pitchDeg: number } => s.headingDeg != null && s.pitchDeg != null,
  );
  if (!located.length) throw new PhoneProcessError('noSensors');

  post({ type: 'progress', step: 'segment', fraction: 0 });
  ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which Google sign-in does not allow
  let session: ort.InferenceSession;
  try {
    session = await ort.InferenceSession.create(job.modelUrl, { executionProviders: ['wasm'] });
  } catch (error) {
    console.error('Could not load the segmentation model', error);
    throw new PhoneProcessError('modelLoad');
  }

  const shots: PhoneShot[] = [];
  for (const [index, shot] of located.entries()) {
    const probe = await createImageBitmap(shot.blob);
    const size = { width: probe.width, height: probe.height };
    probe.close();
    const colorSize = fit(size.width, size.height, COLOR_SIDE);
    const maskSize = fit(size.width, size.height, MASK_SIDE);
    const input = new ort.Tensor('float32', modelInput(await pixels(shot.blob, MODEL_SIZE, MODEL_SIZE)), [
      1,
      3,
      MODEL_SIZE,
      MODEL_SIZE,
    ]);
    const outputs = await session.run({ [session.inputNames[0]]: input });
    const saliency = outputs[session.outputNames[0]].data as Float32Array;
    const image: RgbaImage = { ...colorSize, data: await pixels(shot.blob, colorSize.width, colorSize.height) };
    shots.push({
      headingDeg: shot.headingDeg,
      pitchDeg: shot.pitchDeg,
      ring: shot.spot,
      mask: predictionToMask(saliency, maskSize.width, maskSize.height),
      image,
    });
    post({ type: 'progress', step: 'segment', fraction: (index + 1) / located.length });
  }
  await session.release();

  const { glb, result } = buildObjectModel(
    { roomId: job.roomId, roomName: job.roomName, floor: job.floor, measures: job.measures, photos: job.shots.length },
    shots,
    {
      generator: job.generator,
      engineVersion: job.engineVersion,
      onProgress: (step, fraction) => post({ type: 'progress', step, fraction }),
    },
  );
  post({ type: 'done', glb, result }, [glb.buffer]);
}

self.addEventListener('message', (event: MessageEvent<PhoneJob>) => {
  run(event.data).catch((error: unknown) => {
    const code = error instanceof PhoneProcessError ? error.code : 'phoneFailed';
    post({ type: 'error', code, message: error instanceof Error ? error.message : String(error) });
  });
});

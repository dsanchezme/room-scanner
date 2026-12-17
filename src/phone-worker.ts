/// <reference lib="webworker" />
import type { ModelResult } from './model-format';
import { decodeMaskPng } from './png';
import type { TapeMeasure } from './scale';
import { buildObjectModel, PhoneProcessError, type PhoneShot, type PhoneStep, type RgbaImage } from './phone-object';
import { MODEL_SIZE, predictionToMask, resizeMask } from './segment';
import { pixelsOf, SegmentModel } from './segment-model';

/**
 * Processing a scanned object on the phone, off the page's main thread so the app stays
 * responsive. Decodes the photos and takes the object's outline in each one: the mask kept when
 * the photo was taken (the object the user chose by tapping it, `selection.ts`), or else the
 * segmentation model's most central object (ONNX Runtime Web, WebAssembly, served by the app
 * itself). Then hands everything to `buildObjectModel`. Nothing leaves the device. Thin: the
 * logic is in the pure modules.
 */

export interface PhoneJobShot {
  blob: Blob;
  headingDeg: number | null;
  pitchDeg: number | null;
  spot: number;
  /** The chosen object's outline kept with the photo (PNG, `png.ts`), if it was chosen. */
  mask: Blob | null;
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
  const bitmap = await createImageBitmap(blob);
  try {
    return await pixelsOf(bitmap, { sx: 0, sy: 0, sw: bitmap.width, sh: bitmap.height }, width, height);
  } finally {
    bitmap.close();
  }
}

/** Fits a width × height photo into a box whose longer side is `side`. */
function fit(width: number, height: number, side: number): { width: number; height: number } {
  const k = side / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** A stored mask at the size the hull works with; null if it cannot be read (then the model runs). */
async function storedMask(png: Blob, size: { width: number; height: number }) {
  try {
    return resizeMask(decodeMaskPng(new Uint8Array(await png.arrayBuffer())), size.width, size.height);
  } catch (error) {
    console.warn('Unreadable stored mask, segmenting the photo again', error);
    return null;
  }
}

async function run(job: PhoneJob) {
  const located = job.shots.filter(
    (s): s is PhoneJobShot & { headingDeg: number; pitchDeg: number } => s.headingDeg != null && s.pitchDeg != null,
  );
  if (!located.length) throw new PhoneProcessError('noSensors');

  post({ type: 'progress', step: 'segment', fraction: 0 });
  // The model is loaded only for photos without a usable stored mask.
  let model: SegmentModel | null = null;
  const loadModel = async () => {
    try {
      return await SegmentModel.load(job.modelUrl);
    } catch (error) {
      console.error('Could not load the segmentation model', error);
      throw new PhoneProcessError('modelLoad');
    }
  };

  const shots: PhoneShot[] = [];
  for (const [index, shot] of located.entries()) {
    const probe = await createImageBitmap(shot.blob);
    const size = { width: probe.width, height: probe.height };
    probe.close();
    const colorSize = fit(size.width, size.height, COLOR_SIDE);
    const maskSize = fit(size.width, size.height, MASK_SIDE);
    let mask = shot.mask ? await storedMask(shot.mask, maskSize) : null;
    if (!mask) {
      model ??= await loadModel();
      const saliency = await model.saliency(await pixels(shot.blob, MODEL_SIZE, MODEL_SIZE));
      mask = predictionToMask(saliency, maskSize.width, maskSize.height);
    }
    const image: RgbaImage = { ...colorSize, data: await pixels(shot.blob, colorSize.width, colorSize.height) };
    shots.push({ headingDeg: shot.headingDeg, pitchDeg: shot.pitchDeg, ring: shot.spot, mask, image });
    post({ type: 'progress', step: 'segment', fraction: (index + 1) / located.length });
  }
  await model?.release();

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

/// <reference lib="webworker" />
import { detectFeatures, toGrey } from './features';
import { buildHandModel, type HandShot } from './hand-object';
import type { CapturePattern } from './kinds';
import type { ModelResult } from './model-format';
import { decodeMaskPng } from './png';
import type { TapeMeasure } from './scale';
import type { MatSighting } from './mat';
import { MatDetector } from './mat-detect';
import type { ArPlace, ArTarget } from './ar';
import {
  buildArModel,
  buildMatModel,
  buildObjectModel,
  PhoneProcessError,
  type PhoneCapture,
  type PhoneShot,
  type PhoneStep,
  type RgbaImage,
  type MatShot,
  type ArShot,
} from './phone-object';
import { MODEL_SIZE, predictionToMask, resizeMask } from './segment';
import { pixelsOf, SegmentModel } from './segment-model';
import { buildRoomModel, type RoomShot, type RoomStep } from './room-model';
import type { SessionTrace } from './room-trace';
import { readHits, type SurfaceHit } from './surface';

/**
 * Processing a scanned object on the phone, off the page's main thread so the app stays
 * responsive. Decodes the photos and takes the object's outline in each one: the mask kept when
 * the photo was taken (the object the user chose by tapping it, `selection.ts`), or else the
 * segmentation model's most central object (ONNX Runtime Web, WebAssembly, served by the app
 * itself). Then hands everything to `buildObjectModel`, or for an object turned in the hand to
 * `buildHandModel`. Nothing leaves the device. Thin: the logic is in the pure modules.
 */

export interface PhoneJobShot {
  blob: Blob;
  headingDeg: number | null;
  pitchDeg: number | null;
  spot: number;
  /** The chosen object's outline kept with the photo (PNG, `png.ts`), if it was chosen. */
  mask: Blob | null;
  /** Scan mat captures: the markers found in the photo when it was taken, if that finished. */
  mat?: MatSighting[] | null;
  /** AR captures: where the photo was taken from. */
  ar?: ArPlace | null;
  /** Rooms walked with AR tracking: the surfaces it found with the photo (`surface.ts`). */
  surface?: SurfaceHit[] | null;
}

export interface PhoneJob {
  roomId: string;
  roomName: string;
  floor: string;
  measures: TapeMeasure[];
  shots: PhoneJobShot[];
  /** How the photos were taken: 'hand' (turned in front of a still phone) or walking round it. */
  pattern: CapturePattern;
  /** URL of the segmentation model (`public/models/`). */
  modelUrl: string;
  /** Rooms walked with AR: URL of the object detector that names furniture in the photos (`public/models/`). */
  detectorModelUrl?: string;
  generator: string;
  engineVersion: string;
  /** AR captures: where the object is in the session's space. */
  arTarget?: ArTarget | null;
  /** Rooms walked with AR: the room traced at the start of the walk, if it was. */
  trace?: SessionTrace | null;
  /** The trace's corners were found in the photos (`room-corners.ts`), not tapped. */
  traceFound?: boolean;
}

export type PhoneWorkerMessage =
  | { type: 'progress'; step: PhoneStep | RoomStep | 'segment' | 'features' | 'detect'; fraction: number }
  | { type: 'done'; glb: Uint8Array; result: ModelResult }
  | { type: 'error'; code: string; message: string };

/** Longer side of the photos used for colors, and of the masks used for the shape. */
const COLOR_SIDE = 384;
const MASK_SIDE = 192;
/** Longer side of the grey photos whose details are matched (objects turned in the hand). */
const GREY_SIDE = 480;
/** Longer side of photos searched again for the scan mat (as `PHOTO_SIDE` in `mat-client.ts`). */
const MAT_SIDE = 1600;
/** Rooms: longer side of the photos whose corners are triangulated, and of those the walls' pictures come from. */
const ROOM_FEATURE_SIDE = 480;
const ROOM_COLOR_SIDE = 512;
/** Rooms: corners per photo at most, and least pixels between two. */
const ROOM_FEATURES = 500;
const ROOM_SPACING = 5;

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

/** Loads the segmentation model the first time a photo needs it. */
function lazyModel(url: string) {
  let model: SegmentModel | null = null;
  return {
    async get(): Promise<SegmentModel> {
      if (model) return model;
      try {
        model = await SegmentModel.load(url);
        return model;
      } catch (error) {
        console.error('Could not load the segmentation model', error);
        throw new PhoneProcessError('modelLoad');
      }
    },
    release: () => model?.release(),
  };
}

/** One photo decoded: its size, its colors, and the object's outline at `MASK_SIDE`. */
async function decode(shot: PhoneJobShot, model: ReturnType<typeof lazyModel>) {
  const probe = await createImageBitmap(shot.blob);
  const size = { width: probe.width, height: probe.height };
  probe.close();
  const colorSize = fit(size.width, size.height, COLOR_SIDE);
  const maskSize = fit(size.width, size.height, MASK_SIDE);
  // The model runs only for photos without a usable stored outline.
  let mask = shot.mask ? await storedMask(shot.mask, maskSize) : null;
  if (!mask) {
    const saliency = await (await model.get()).saliency(await pixels(shot.blob, MODEL_SIZE, MODEL_SIZE));
    mask = predictionToMask(saliency, maskSize.width, maskSize.height);
  }
  const image: RgbaImage = { ...colorSize, data: await pixels(shot.blob, colorSize.width, colorSize.height) };
  return { size, mask, image };
}

/** Decodes every photo, reporting progress as the 'segment' step. */
async function decodeAll<S extends PhoneJobShot, T>(
  shots: readonly S[],
  model: ReturnType<typeof lazyModel>,
  build: (shot: S, decoded: Awaited<ReturnType<typeof decode>>) => Promise<T>,
): Promise<T[]> {
  post({ type: 'progress', step: 'segment', fraction: 0 });
  const out: T[] = [];
  for (const [index, shot] of shots.entries()) {
    out.push(await build(shot, await decode(shot, model)));
    post({ type: 'progress', step: 'segment', fraction: (index + 1) / shots.length });
  }
  await model.release();
  return out;
}

/**
 * A room walked with AR tracking: each photo decoded twice (grey, to find its corners; small and
 * in color, for the walls' pictures), then `buildRoomModel`. No segmentation model is needed.
 */
async function runRoom(job: PhoneJob, capture: PhoneCapture) {
  const placed = job.shots.filter((s): s is PhoneJobShot & { ar: ArPlace } => !!s.ar);
  post({ type: 'progress', step: 'features', fraction: 0 });
  const shots: RoomShot[] = [];
  for (const [index, shot] of placed.entries()) {
    const probe = await createImageBitmap(shot.blob);
    const size = { width: probe.width, height: probe.height };
    probe.close();
    // Never enlarged: a small photo has no more detail for it.
    const longer = Math.max(size.width, size.height);
    const grey = fit(size.width, size.height, Math.min(longer, ROOM_FEATURE_SIDE));
    const color = fit(size.width, size.height, Math.min(longer, ROOM_COLOR_SIDE));
    const greyImage = toGrey(await pixels(shot.blob, grey.width, grey.height), grey.width, grey.height);
    const everywhere = { ...grey, data: new Uint8Array(grey.width * grey.height).fill(1) };
    shots.push({
      place: shot.ar,
      image: { ...color, data: await pixels(shot.blob, color.width, color.height) },
      features: detectFeatures(greyImage, everywhere, ROOM_FEATURES, ROOM_SPACING),
      featureSize: grey,
      surface: readHits(shot.surface),
    });
    post({ type: 'progress', step: 'features', fraction: (index + 1) / placed.length });
  }
  if (job.detectorModelUrl) await detectFurniture(job.detectorModelUrl, shots);
  const { glb, result } = buildRoomModel(capture, shots, {
    generator: job.generator,
    engineVersion: job.engineVersion,
    onProgress: (step, fraction) => post({ type: 'progress', step, fraction }),
    trace: job.trace ?? null,
    traceFound: job.traceFound === true,
  });
  post({ type: 'done', glb, result }, [glb.buffer]);
}

/** At most this many photos of a walk go through the object detector, spread over the walk. */
const MAX_DETECT_PHOTOS = 80;

/**
 * Names the furniture in the photos (`furniture-detector.ts`), for `photo-kinds.ts` to vote on.
 * If the detector cannot run, the room is still made: its boxes keep the guess from their size.
 */
async function detectFurniture(modelUrl: string, shots: RoomShot[]) {
  post({ type: 'progress', step: 'detect', fraction: 0 });
  const step = Math.max(1, shots.length / MAX_DETECT_PHOTOS);
  const picked = [
    ...new Set(Array.from({ length: Math.min(shots.length, MAX_DETECT_PHOTOS) }, (_, i) => Math.floor(i * step))),
  ];
  try {
    const { loadFurnitureDetector } = await import('./furniture-detector');
    const detector = await loadFurnitureDetector(modelUrl);
    try {
      for (const [n, index] of picked.entries()) {
        shots[index] = { ...shots[index], detections: detector.detect(shots[index].image) };
        post({ type: 'progress', step: 'detect', fraction: (n + 1) / picked.length });
      }
    } finally {
      detector.close();
    }
  } catch (error) {
    console.warn('Could not recognize the furniture in the photos', error);
  }
}

async function run(job: PhoneJob) {
  const capture: PhoneCapture = {
    roomId: job.roomId,
    roomName: job.roomName,
    floor: job.floor,
    measures: job.measures,
    photos: job.shots.length,
  };
  if (job.pattern === 'walk') return runRoom(job, capture);
  const options = {
    generator: job.generator,
    engineVersion: job.engineVersion,
    onProgress: (step: PhoneStep, fraction: number) => post({ type: 'progress', step, fraction }),
  };
  const model = lazyModel(job.modelUrl);

  let built;
  if (job.pattern === 'mat') {
    // The mat places the photos; a photo whose markers were not looked for yet is searched now.
    const detector = new MatDetector();
    const shots = await decodeAll<PhoneJobShot, MatShot>(job.shots, model, async (shot, { size, mask, image }) => {
      let sightings = shot.mat ?? null;
      if (!sightings) {
        const small = fit(size.width, size.height, MAT_SIDE);
        sightings = detector.detect(
          { ...small, data: await pixels(shot.blob, small.width, small.height) },
          size.width / small.width,
        );
      }
      return { view: { ...size, sightings }, mask, image };
    });
    built = buildMatModel(capture, shots, options);
  } else if (job.pattern === 'ar') {
    // AR tracking placed the photos, in meters.
    const placed = job.shots.filter((s): s is PhoneJobShot & { ar: ArPlace } => !!s.ar);
    const shots = await decodeAll<PhoneJobShot & { ar: ArPlace }, ArShot>(
      placed,
      model,
      async (shot, { mask, image }) => ({
        place: shot.ar,
        mask,
        image,
      }),
    );
    built = buildArModel(capture, shots, job.arTarget ?? null, options);
  } else if (job.pattern === 'hand') {
    // The phone stood still: the photos are placed from their details, not from the sensors.
    const shots = await decodeAll<PhoneJobShot, HandShot>(job.shots, model, async (shot, { size, mask, image }) => {
      const greySize = fit(size.width, size.height, GREY_SIDE);
      return {
        turn: shot.spot,
        pitchDeg: shot.pitchDeg,
        mask,
        image,
        grey: toGrey(await pixels(shot.blob, greySize.width, greySize.height), greySize.width, greySize.height),
        greyMask: resizeMask(mask, greySize.width, greySize.height),
      };
    });
    built = buildHandModel(capture, shots, options);
  } else {
    const located = job.shots.filter(
      (s): s is PhoneJobShot & { headingDeg: number; pitchDeg: number } => s.headingDeg != null && s.pitchDeg != null,
    );
    if (!located.length) throw new PhoneProcessError('noSensors');
    const shots = await decodeAll(located, model, async (shot, { mask, image }): Promise<PhoneShot> => ({
      headingDeg: shot.headingDeg,
      pitchDeg: shot.pitchDeg,
      ring: shot.spot,
      mask,
      image,
    }));
    built = buildObjectModel(capture, shots, options);
  }
  const { glb, result } = built;
  post({ type: 'done', glb, result }, [glb.buffer]);
}

self.addEventListener('message', (event: MessageEvent<PhoneJob>) => {
  run(event.data).catch((error: unknown) => {
    const code = error instanceof PhoneProcessError ? error.code : 'phoneFailed';
    post({ type: 'error', code, message: error instanceof Error ? error.message : String(error) });
  });
});

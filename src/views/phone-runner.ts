import { listShots, saveModel, type Room } from '../db';
import { t } from '../i18n';
import { profileOf } from '../kinds';
import { phoneProgress, phoneRuns } from '../phone-run';
import type { PhoneJob, PhoneWorkerMessage } from '../phone-worker';
import { parseTrace } from '../room-trace';
import { findCornersInPhotos, type CornerMiss, type CornerOutcome } from './corner-search';
import { SEGMENT_MODEL_PATH } from '../segment';
import { DETECTOR_MODEL_PATH } from '../selector';
import { toast } from '../ui';

/**
 * Processing a scanned object, or a room walked with AR tracking, on this phone: starts the worker (`phone-worker.ts`), follows its
 * progress in `phoneRuns` so every screen can show it, and stores the model like one from a PC.
 * Runs in the page, not in a screen, so it keeps going while the user looks at other screens;
 * closing the app stops it (it can simply be started again).
 */

/** Starts processing an object or a room on this phone. False if it is already being processed. */
export function processOnPhone(room: Room): Promise<boolean> | false {
  if (!phoneRuns.begin(room.id, room.name)) return false;
  phoneRuns.update(room.id, 'process', 0, 'prepare');
  return run(room).then(
    () => {
      phoneRuns.finish(room.id);
      toast(t('run.finished', { name: room.name }));
      return true;
    },
    (error: { code?: string }) => {
      console.error('Processing on the phone failed', error);
      phoneRuns.fail(room.id, error.code ?? 'phoneFailed');
      return false;
    },
  );
}

async function run(room: Room): Promise<void> {
  const shots = await listShots(room.id);
  const pattern = profileOf(room).pattern;
  const isRoom = pattern === 'walk';
  // A room walked without tracing it: its corners are looked for in the photos first.
  let trace = parseTrace(room.walkTrace);
  const searchCorners = isRoom && !trace;
  // Why the corners were not found, shown instead if the walls are not found in the points either.
  let miss: CornerMiss | null = null;
  if (searchCorners) {
    phoneRuns.update(room.id, 'process', 0, 'corners');
    const tapeHeight = room.measures.find((m) => m.key === 'height')?.valueCm ?? null;
    const outcome = await findCornersInPhotos(shots, tapeHeight, (f) =>
      phoneRuns.update(room.id, 'process', phoneProgress('corners', f, true, true), 'corners'),
    ).catch((error: unknown): CornerOutcome => {
      console.warn('The corners could not be found in the photos', error);
      return { trace: null, miss: 'cornersNoRoom' };
    });
    trace = outcome.trace;
    miss = outcome.miss;
  }
  const job: PhoneJob = {
    roomId: room.id,
    roomName: room.name,
    floor: room.floor,
    measures: room.measures.map(({ key, valueCm }) => ({ key, valueCm })),
    shots: shots.map(({ blob, headingDeg, pitchDeg, spot, mask, mat, ar, surface }) => ({
      blob,
      headingDeg,
      pitchDeg,
      spot,
      mask: mask ?? null,
      mat: mat ?? null,
      ar: ar ?? null,
      surface: surface ?? null,
    })),
    arTarget: room.arTarget ?? null,
    trace,
    traceFound: searchCorners && trace !== null,
    pattern,
    modelUrl: new URL(SEGMENT_MODEL_PATH, location.href).href,
    detectorModelUrl: new URL(DETECTOR_MODEL_PATH, location.href).href,
    generator: `Room Scanner ${__APP_VERSION__} (phone)`,
    engineVersion: `phone-${__APP_VERSION__}`,
  };
  const worker = new Worker(new URL('../phone-worker.ts', import.meta.url), { type: 'module' });
  try {
    const done = await new Promise<Extract<PhoneWorkerMessage, { type: 'done' }>>((resolve, reject) => {
      worker.addEventListener('message', (event: MessageEvent<PhoneWorkerMessage>) => {
        const message = event.data;
        if (message.type === 'progress') {
          phoneRuns.update(
            room.id,
            'process',
            phoneProgress(message.step, message.fraction, isRoom, searchCorners),
            message.step,
          );
        } else if (message.type === 'done') {
          resolve(message);
        } else {
          // Walls found neither in the photos nor in the points: say why the photos gave none.
          const code = message.code === 'wallsNotFound' && miss ? miss : message.code;
          reject(Object.assign(new Error(message.message), { code }));
        }
      });
      // A worker that cannot even start (out of memory, script blocked) ends up here.
      worker.addEventListener('error', (event) =>
        reject(Object.assign(new Error(event.message), { code: 'phoneFailed' })),
      );
      worker.postMessage(job);
    });
    phoneRuns.update(room.id, 'save', 0);
    await saveModel({
      roomId: room.id,
      glb: new Blob([done.glb as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }),
      result: done.result,
      objects: done.result.objects,
      receivedAt: Date.now(),
      source: 'phone',
    });
  } finally {
    worker.terminate();
  }
}

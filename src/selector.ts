import type { Mask } from './hull';
import type { DetectedBox } from './outline';
import type { OutlineRequest, OutlineResponse } from './outline-worker';
import type { NormPoint, OutlineAt, Size } from './selection';

/** The outline and detector models, served by the app itself (`public/models/`). */
export const OUTLINE_MODEL_PATH = 'models/magic_touch.tflite';
export const DETECTOR_MODEL_PATH = 'models/efficientdet_lite0.tflite';
export const HAND_MODEL_PATH = 'models/hand_landmarker.task';

type Waiting =
  | { kind: 'mask'; resolve: (mask: Mask) => void; reject: (error: Error) => void }
  | { kind: 'boxes'; resolve: (boxes: DetectedBox[]) => void; reject: (error: Error) => void };

/**
 * The page's side of `outline-worker.ts`: loads the models once and turns each request into a
 * promise. One request runs at a time in the worker; `busy` tells the capture screen when it can
 * send the next preview frame without queueing behind the photos' masks. Thin.
 */
export class Selector {
  private readonly worker = new Worker(new URL('./outline-worker.ts', import.meta.url), { type: 'module' });
  private readonly pending = new Map<number, Waiting>();
  private nextId = 1;
  readonly ready: Promise<void>;

  /** With `hand`, the object is held in the hand and the hand is taken out of its outlines. */
  constructor(private readonly options: { hand?: boolean } = {}) {
    this.ready = new Promise((resolve, reject) => {
      this.worker.addEventListener('message', (event: MessageEvent<OutlineResponse>) => {
        const message = event.data;
        if (message.type === 'ready') return resolve();
        if (message.type === 'error' && message.id == null) return reject(new Error(message.message));
        const waiting = this.pending.get(message.id!);
        if (!waiting) return;
        this.pending.delete(message.id!);
        if (message.type === 'mask' && waiting.kind === 'mask')
          waiting.resolve({ width: message.width, height: message.height, data: message.data });
        else if (message.type === 'boxes' && waiting.kind === 'boxes') waiting.resolve(message.boxes);
        else waiting.reject(new Error(message.type === 'error' ? message.message : 'Unexpected answer'));
      });
      this.worker.addEventListener('error', (event) => reject(new Error(event.message)));
    });
    this.ready.catch(() => undefined); // reported to whoever awaits it
    this.send({
      type: 'load',
      outlineModelUrl: new URL(OUTLINE_MODEL_PATH, location.href).href,
      detectorModelUrl: new URL(DETECTOR_MODEL_PATH, location.href).href,
      handModelUrl: new URL(HAND_MODEL_PATH, location.href).href,
    });
  }

  /** Requests still running in the worker. */
  get busy() {
    return this.pending.size > 0;
  }

  /** An `OutlineAt` over one frame or photo; a frame (ImageBitmap) is handed over to the worker. */
  over(source: ImageBitmap | Blob): OutlineAt {
    return (point: NormPoint, size: Size) => {
      // An ImageBitmap can be sent once; later outlines of the same frame need their own copy.
      const own = source instanceof Blob ? source : createImageBitmap(source);
      return Promise.resolve(own).then(
        (copy) =>
          new Promise<Mask>((resolve, reject) => {
            const id = this.nextId++;
            this.pending.set(id, { kind: 'mask', resolve, reject });
            this.send(
              { type: 'outline', id, source: copy, point, size, hand: this.options.hand },
              copy instanceof ImageBitmap ? [copy] : [],
            );
          }),
      );
    };
  }

  /** Common objects in a preview frame, for hints before the tap; the frame is handed over. */
  detect(frame: ImageBitmap): Promise<DetectedBox[]> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { kind: 'boxes', resolve, reject });
      this.send({ type: 'detect', id, source: frame }, [frame]);
    });
  }

  stop() {
    this.worker.terminate();
    for (const { reject } of this.pending.values()) reject(new Error('Stopped'));
    this.pending.clear();
  }

  private send(request: OutlineRequest, transfer: Transferable[] = []) {
    this.worker.postMessage(request, transfer);
  }
}

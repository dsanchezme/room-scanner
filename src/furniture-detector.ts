import { ObjectDetector } from '@mediapipe/tasks-vision';
import { mediapipeFileset } from './mediapipe-fileset';
import { COCO_KINDS, type PhotoDetection } from './photo-kinds';
import type { RgbaImage } from './phone-object';

/**
 * The object detector (EfficientDet-Lite0, served by the app, run on the CPU in WebAssembly) for a
 * walked room's photos, in the phone's processing worker. It reports only the furniture
 * `photo-kinds.ts` knows, and every detection it is fairly sure of: the votes across photos
 * decide. Nothing leaves the device. Thin: the rules are in `photo-kinds.ts`.
 */

/** Detections scoring less are not even reported (the votes use `PHOTO_KINDS.minScore`). */
const REPORT_SCORE = 0.3;

export type DetectFurniture = (image: RgbaImage) => PhotoDetection[];

export async function loadFurnitureDetector(modelUrl: string): Promise<{ detect: DetectFurniture; close: () => void }> {
  const detector = await ObjectDetector.createFromOptions(await mediapipeFileset(), {
    baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' },
    scoreThreshold: REPORT_SCORE,
    categoryAllowlist: Object.keys(COCO_KINDS),
    maxResults: 10,
    runningMode: 'IMAGE',
  });
  const detect: DetectFurniture = (image) => {
    // A copy: ImageData takes only pixels in a plain ArrayBuffer.
    const frame = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
    return detector.detect(frame).detections.flatMap((d) => {
      const top = d.categories[0];
      const box = d.boundingBox;
      if (!top || !box) return [];
      return [
        {
          label: top.categoryName,
          score: top.score,
          x: box.originX / image.width,
          y: box.originY / image.height,
          w: box.width / image.width,
          h: box.height / image.height,
        },
      ];
    });
  };
  return { detect, close: () => detector.close() };
}

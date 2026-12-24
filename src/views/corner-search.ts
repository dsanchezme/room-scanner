import { cameraCenter } from '../ar';
import type { Shot } from '../db';
import { DepthModel } from '../depth-model';
import { depthInputSize, findRoomCorners, foundTrace, photoCreases, pickPhotos, walkFloor } from '../room-corners';
import type { SessionTrace } from '../room-trace';

/**
 * Finds a walked room's corners in its photos before the phone builds its model, when the room was
 * not traced (`room-corners.ts` has the method). Thin: it loads the depth model, turns the chosen
 * photos into the model's pictures and hands the maps to the pure code. Nothing leaves the device.
 * Returns null when it cannot (no floor found, the model cannot load, no room comes out): the
 * processing then finds the walls in the points as before.
 */
export async function findCornersInPhotos(
  shots: readonly Shot[],
  tapeHeightCm: number | null,
  progress: (fraction: number) => void,
): Promise<SessionTrace | null> {
  const floorY = walkFloor(shots.map((s) => ({ place: s.ar ?? null, hits: s.surface ?? null })));
  if (floorY === null) return null;
  const chosen = pickPhotos(shots.map((s) => s.ar ?? null));
  if (!chosen.length) return null;
  // The model's download (once, then cached) is the first tenth of this step.
  const model = await DepthModel.load((bytes, total) => progress((0.1 * bytes) / total));
  try {
    const creases = [];
    for (const [k, index] of chosen.entries()) {
      const shot = shots[index];
      const pixels = await pictureOf(shot.blob);
      const { map } = await model.run(pixels.data, pixels.width, pixels.height);
      creases.push(photoCreases(map, shot.ar!, index));
      progress(0.1 + (0.9 * (k + 1)) / chosen.length);
    }
    const heightM = tapeHeightCm != null && tapeHeightCm > 0 ? tapeHeightCm / 100 : null;
    const room = findRoomCorners({
      creases,
      floorY,
      ceilingY: heightM === null ? null : floorY + heightM,
      cameras: shots.flatMap((s) => (s.ar ? [cameraCenter(s.ar)] : [])),
      hits: shots.map((s) => ({ hits: s.surface ?? null })),
    });
    if (!room) return null;
    return foundTrace(room, floorY, heightM ?? (room.ceilingY === null ? null : room.ceilingY - floorY));
  } finally {
    model.release();
  }
}

/** A photo as the depth model's picture: RGBA at `depthInputSize`. */
async function pictureOf(blob: Blob): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  const size = depthInputSize(bitmap.width, bitmap.height);
  const canvas = new OffscreenCanvas(size.width, size.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  return context.getImageData(0, 0, size.width, size.height);
}

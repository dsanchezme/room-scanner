import type { Capture } from './manifest';
import type { Lens } from './pipeline';
import { quaternionOf, translationOf } from '../../src/photo-camera';

/**
 * Writes what the capture knows about its cameras in the forms COLMAP reads. Pure.
 *
 * - `knownModel`: a COLMAP text model (`cameras.txt`, `images.txt`, empty `points3D.txt`) with one
 *   pinhole camera and every photo's known pose. COLMAP 4 checks each photo's frame against the
 *   database, and its text reader gives a photo the frame of its own id, so the ids here must be
 *   the database's (`ids`, from `colmap-db.ts`; a single camera is camera 1). A photo the database
 *   does not have is left out.
 * - `alignmentReferences`: one `name x y z` line per photo with a known center, for
 *   `model_aligner --ref_is_gps 0`.
 */

const num = (v: number) => String(Math.round(v * 1e9) / 1e9);

/** Photo name inside the job's image folder (the manifest's file without `photos/`). */
const nameOf = (file: string) => file.slice('photos/'.length);

export function knownModel(
  capture: Capture,
  lens: Lens,
  ids: ReadonlyMap<string, number>,
): { cameras: string; images: string; points: string } {
  const cameras = [
    '# Camera list: CAMERA_ID, MODEL, WIDTH, HEIGHT, PARAMS[]',
    `1 PINHOLE ${lens.width} ${lens.height} ${[lens.fx, lens.fy, lens.cx, lens.cy].map(num).join(' ')}`,
    '',
  ].join('\n');
  const lines = ['# Image list: IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME, then its 2D points (none)'];
  for (const photo of capture.photos) {
    const id = ids.get(nameOf(photo.file));
    if (!photo.camera || id == null) continue;
    const q = quaternionOf(photo.camera.rotation);
    const t = translationOf(photo.camera);
    lines.push(`${id} ${[...q, ...t].map(num).join(' ')} 1 ${nameOf(photo.file)}`, '');
  }
  return { cameras, images: lines.join('\n') + '\n', points: '# 3D point list (empty)\n' };
}

export function alignmentReferences(capture: Capture): string {
  return capture.photos
    .flatMap((p) => (p.camera ? [`${nameOf(p.file)} ${p.camera.center.map(num).join(' ')}`] : []))
    .join('\n')
    .concat('\n');
}

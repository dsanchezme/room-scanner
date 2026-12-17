import { mulMatVec, quatToMat, scale, transpose, type Mat3, type Vec3 } from './math';

/**
 * Readers for COLMAP's text model (`model_converter --output_type TXT`). Pure.
 *
 * `images.txt` holds two lines per registered image: the pose, then its 2D points (which may be
 * an empty line). Poses are camera-from-world: x_cam = R · x_world + t.
 */

export interface CameraPose {
  imageId: number;
  /** Camera (intrinsics) of `cameras.txt` the image was taken with. */
  cameraId: number;
  name: string;
  /** Camera center in world coordinates: −Rᵀt. */
  center: Vec3;
  /** Camera axes in world coordinates: x (image right), y (image down), z (viewing direction). */
  right: Vec3;
  down: Vec3;
  forward: Vec3;
}

export function parseImagesTxt(text: string): CameraPose[] {
  const lines = text.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && lines[i].startsWith('#')) i++;
  const poses: CameraPose[] = [];
  for (; i < lines.length; i += 2) {
    const line = lines[i].trim();
    if (!line) continue; // trailing blank lines at the end of the file
    const parts = line.split(/\s+/);
    if (parts.length < 10) throw new Error(`Malformed images.txt line: ${line.slice(0, 80)}`);
    const [qw, qx, qy, qz, tx, ty, tz] = parts.slice(1, 8).map(Number);
    if (![qw, qx, qy, qz, tx, ty, tz].every(Number.isFinite)) {
      throw new Error(`Malformed pose in images.txt: ${line.slice(0, 80)}`);
    }
    const r: Mat3 = quatToMat(qw, qx, qy, qz);
    const rt = transpose(r);
    poses.push({
      imageId: Number(parts[0]),
      cameraId: Number(parts[8]),
      name: parts.slice(9).join(' '),
      center: scale(mulMatVec(rt, [tx, ty, tz]), -1),
      right: r[0],
      down: r[1],
      forward: r[2],
    });
  }
  return poses;
}

/** Number of registered images in an `images.txt`. */
export const countRegistered = (text: string) => parseImagesTxt(text).length;

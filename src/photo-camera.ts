import type { Camera, Vec3 } from './hull';

/**
 * A photo's full camera, as the capture knew it: where the camera was, which way it looked and
 * its lens, in the form the archive stores and the PC engine hands to COLMAP. Shared by the app
 * (`export.ts`, which writes it) and the engine (`manifest.ts`, which reads it back and checks
 * it). Pure.
 *
 * World frame: meters, Y up (against gravity). For AR it is the AR session's space; for the scan
 * mat it is the mat's frame (origin in the middle of the sheet).
 *
 * Camera frame, as in COLMAP and OpenCV: x right, y down, z forward. `rotation` is the row-major
 * camera-from-world rotation, so a world point p is at `rotation · (p − center)` in camera
 * coordinates. Lens: pinhole, in pixels of the stored photo.
 */

/** Where a photo's camera came from: the phone's AR tracking, or the printed scan mat. */
export type PoseSource = 'ar' | 'mat';

export interface PhotoCamera {
  source: PoseSource;
  /** Camera-from-world rotation, row-major 3 × 3. */
  rotation: [number, number, number, number, number, number, number, number, number];
  /** Camera center, meters in the world frame. */
  center: Vec3;
  /** Focal lengths and principal point, pixels of the stored photo. */
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

/** Photo origin: the camera's photo mode, a frame of the live video, or the AR session's camera image. */
export type PhotoSource = 'photo' | 'video' | 'ar';
export const PHOTO_SOURCES: readonly PhotoSource[] = ['photo', 'video', 'ar'];

/** Largest camera distance from the world origin the engine accepts, meters (a big house). */
export const MAX_CENTER_M = 100;

const round = (v: number, digits: number) => {
  const k = 10 ** digits;
  return Math.round(v * k) / k || 0; // never −0
};

/**
 * The archive's camera for a `hull.ts` camera (`arCamera`, `matCamera`), rounded to what matters:
 * the rotation to 1e-6, the center to a tenth of a millimeter, the lens to a hundredth of a pixel.
 * The hull camera's focal length is shared by both axes unless `focal` gives each its own.
 */
export function photoCamera(
  source: PoseSource,
  cam: Camera,
  focal: { fx: number; fy: number } = { fx: cam.focal, fy: cam.focal },
): PhotoCamera {
  const down: Vec3 = [-cam.up[0], -cam.up[1], -cam.up[2]];
  const rows = [cam.right, down, cam.forward].flat();
  return {
    source,
    rotation: rows.map((v) => round(v, 6)) as PhotoCamera['rotation'],
    center: cam.center.map((v) => round(v, 4)) as Vec3,
    fx: round(focal.fx, 2),
    fy: round(focal.fy, 2),
    cx: round(cam.cx, 2),
    cy: round(cam.cy, 2),
  };
}

/** Unit quaternion [w, x, y, z] of a row-major rotation matrix (COLMAP's `images.txt` order). */
export function quaternionOf(r: readonly number[]): [number, number, number, number] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = r;
  const trace = m00 + m11 + m22;
  let q: [number, number, number, number];
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = [0.25 / s, (m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [(m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s];
  }
  const n = Math.hypot(...q) || 1;
  const sign = q[0] < 0 ? -1 : 1; // one of the two equal quaternions, with w ≥ 0
  return q.map((v) => (sign * v) / n) as [number, number, number, number];
}

/** COLMAP's translation for a camera: t = −R · center. */
export function translationOf(cam: Pick<PhotoCamera, 'rotation' | 'center'>): Vec3 {
  const r = cam.rotation;
  const c = cam.center;
  return [0, 1, 2].map((i) => -(r[i * 3] * c[0] + r[i * 3 + 1] * c[1] + r[i * 3 + 2] * c[2])) as Vec3;
}

/** How far a 3 × 3 matrix is from a rotation: the largest entry of RᵀR − I, and its determinant. */
function orthonormality(r: readonly number[]): { error: number; det: number } {
  let error = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let dot = 0;
      for (let k = 0; k < 3; k++) dot += r[k * 3 + i] * r[k * 3 + j];
      error = Math.max(error, Math.abs(dot - (i === j ? 1 : 0)));
    }
  }
  const det =
    r[0] * (r[4] * r[8] - r[5] * r[7]) - r[1] * (r[3] * r[8] - r[5] * r[6]) + r[2] * (r[3] * r[7] - r[4] * r[6]);
  return { error, det };
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Reads a camera from an archive (untrusted): null unless every number is sound: a proper
 * rotation, a center within `MAX_CENTER_M`, positive focal lengths and a principal point inside a
 * photo of `width × height` pixels (when known).
 */
export function parsePhotoCamera(raw: unknown, width: number, height: number): PhotoCamera | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (c.source !== 'ar' && c.source !== 'mat') return null;
  const r = c.rotation;
  const center = c.center;
  if (!Array.isArray(r) || r.length !== 9 || !r.every(finite)) return null;
  if (!Array.isArray(center) || center.length !== 3 || !center.every(finite)) return null;
  if (center.some((v) => Math.abs(v) > MAX_CENTER_M)) return null;
  const { error, det } = orthonormality(r);
  if (error > 1e-3 || Math.abs(det - 1) > 1e-3) return null;
  const { fx, fy, cx, cy } = c;
  if (!finite(fx) || !finite(fy) || !finite(cx) || !finite(cy) || fx <= 0 || fy <= 0) return null;
  if (fx > 1e5 || fy > 1e5) return null;
  if (width > 0 && height > 0 && (cx < 0 || cx > width || cy < 0 || cy > height)) return null;
  return {
    source: c.source,
    rotation: r as PhotoCamera['rotation'],
    center: center as Vec3,
    fx,
    fy,
    cx,
    cy,
  };
}

/**
 * One lens for every photo, when they agree: the median focal lengths and principal point of the
 * photos with a known camera, if every photo of the capture is the same size and every known lens
 * is within `tolerance` (share) of the median. Null otherwise: the photos then keep a camera each.
 */
export function sharedLens(
  photos: readonly { width: number; height: number; camera: PhotoCamera | null }[],
  tolerance = 0.01,
): { width: number; height: number; fx: number; fy: number; cx: number; cy: number } | null {
  const posed = photos.filter((p) => p.camera);
  if (!posed.length) return null;
  const sizes = new Set(photos.map((p) => `${p.width}x${p.height}`));
  if (sizes.size !== 1 || !posed[0].width || !posed[0].height) return null;
  const median = (vs: number[]) => {
    const s = [...vs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const lens = {
    fx: median(posed.map((p) => p.camera!.fx)),
    fy: median(posed.map((p) => p.camera!.fy)),
    cx: median(posed.map((p) => p.camera!.cx)),
    cy: median(posed.map((p) => p.camera!.cy)),
  };
  const scale = Math.max(posed[0].width, posed[0].height);
  const off = posed.some(
    (p) =>
      Math.abs(p.camera!.fx - lens.fx) > tolerance * lens.fx ||
      Math.abs(p.camera!.fy - lens.fy) > tolerance * lens.fy ||
      Math.abs(p.camera!.cx - lens.cx) > tolerance * scale ||
      Math.abs(p.camera!.cy - lens.cy) > tolerance * scale,
  );
  return off ? null : { width: posed[0].width, height: posed[0].height, ...lens };
}

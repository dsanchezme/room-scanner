import type { Mask } from '../../src/hull';
import type { CameraPose } from './colmap';
import type { Vec3 } from './math';

/**
 * Using the object the user chose by tapping it (the app keeps its outline with every photo,
 * `src/selection.ts`) to pick it out of the reconstruction. Pure.
 *
 * Two uses: the photos' rays through the object's center meet at the object even when the user
 * did not keep it in the exact middle of the screen (`targetDirection`), and a point of the
 * model belongs to the object only when it falls inside the object's outline in most photos
 * that see it (`SilhouetteFilter`): that drops the chair tucked under the table, which the box
 * around the table still holds.
 */

/** A COLMAP camera's intrinsics, in pixels of the photos it took. */
export interface Intrinsics {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** Radial distortion (COLMAP's k, or k1 and k2). */
  k1: number;
  k2: number;
}

/**
 * Reads a `cameras.txt` (COLMAP's text model). The models the engine can meet are read; others
 * are skipped, and photos taken with them are simply not used here.
 */
export function parseCamerasTxt(text: string): Map<number, Intrinsics> {
  const cameras = new Map<number, Intrinsics>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [id, model, ...rest] = line.split(/\s+/);
    const [width, height, ...p] = rest.map(Number);
    if (![width, height, ...p].every(Number.isFinite)) continue;
    const base = { width, height };
    let intrinsics: Intrinsics | null = null;
    if (model === 'SIMPLE_PINHOLE' && p.length >= 3) {
      intrinsics = { ...base, fx: p[0], fy: p[0], cx: p[1], cy: p[2], k1: 0, k2: 0 };
    } else if (model === 'PINHOLE' && p.length >= 4) {
      intrinsics = { ...base, fx: p[0], fy: p[1], cx: p[2], cy: p[3], k1: 0, k2: 0 };
    } else if (model === 'SIMPLE_RADIAL' && p.length >= 4) {
      intrinsics = { ...base, fx: p[0], fy: p[0], cx: p[1], cy: p[2], k1: p[3], k2: 0 };
    } else if (model === 'RADIAL' && p.length >= 5) {
      intrinsics = { ...base, fx: p[0], fy: p[0], cx: p[1], cy: p[2], k1: p[3], k2: p[4] };
    }
    if (intrinsics && intrinsics.fx > 0 && intrinsics.fy > 0) cameras.set(Number(id), intrinsics);
  }
  return cameras;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Where a world point lands in a photo, as shares of it (0–1); null when behind the camera. */
export function projectToPhoto(pose: CameraPose, cam: Intrinsics, point: Vec3): { x: number; y: number } | null {
  const d: Vec3 = [point[0] - pose.center[0], point[1] - pose.center[1], point[2] - pose.center[2]];
  const z = dot(d, pose.forward);
  if (z <= 1e-9) return null;
  const u = dot(d, pose.right) / z;
  const v = dot(d, pose.down) / z;
  const r2 = u * u + v * v;
  const k = 1 + cam.k1 * r2 + cam.k2 * r2 * r2;
  return { x: (cam.fx * u * k + cam.cx) / cam.width, y: (cam.fy * v * k + cam.cy) / cam.height };
}

/**
 * Direction (world, unit length) of the ray from a camera through a point of its photo given in
 * shares of it. The distortion is undone by a few fixed-point steps, plenty for phone lenses.
 */
export function targetDirection(pose: CameraPose, cam: Intrinsics, at: { x: number; y: number }): Vec3 {
  const du = (at.x * cam.width - cam.cx) / cam.fx;
  const dv = (at.y * cam.height - cam.cy) / cam.fy;
  let u = du;
  let v = dv;
  for (let i = 0; i < 5; i++) {
    const r2 = u * u + v * v;
    const k = 1 + cam.k1 * r2 + cam.k2 * r2 * r2;
    u = du / k;
    v = dv / k;
  }
  const dir: Vec3 = [0, 1, 2].map((i) => pose.forward[i] + u * pose.right[i] + v * pose.down[i]) as Vec3;
  const n = Math.hypot(...dir);
  return [dir[0] / n, dir[1] / n, dir[2] / n];
}

export interface SilhouetteView {
  pose: CameraPose;
  cam: Intrinsics;
  mask: Mask;
}

/** A point is the object when it is inside the outline in at least this share of the photos that see it. */
export const SILHOUETTE_KEEP = 0.6;
/** Points seen by fewer photos than this are kept: too few outlines to judge them. */
export const MIN_SILHOUETTE_VIEWS = 3;

/** The mask grown by one pixel all round, so points on the outline's edge are not lost to rounding. */
export function dilate(mask: Mask): Mask {
  const { width: w, height: h } = mask;
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask.data[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) data[ny * w + nx] = 1;
        }
      }
    }
  }
  return { width: w, height: h, data };
}

/** Decides, point by point, whether a point of the model is the chosen object. */
export class SilhouetteFilter {
  private readonly views: readonly SilhouetteView[];

  constructor(
    views: readonly SilhouetteView[],
    private readonly keepShare = SILHOUETTE_KEEP,
  ) {
    this.views = views.map((v) => ({ ...v, mask: dilate(v.mask) }));
  }

  /** Share of the photos that see the point with the point inside the object's outline, and their number. */
  vote(point: Vec3): { inside: number; seen: number } {
    let inside = 0;
    let seen = 0;
    for (const { pose, cam, mask } of this.views) {
      const at = projectToPhoto(pose, cam, point);
      if (!at || at.x < 0 || at.y < 0 || at.x >= 1 || at.y >= 1) continue;
      seen++;
      const px = Math.floor(at.x * mask.width);
      const py = Math.floor(at.y * mask.height);
      if (mask.data[py * mask.width + px]) inside++;
    }
    return { inside, seen };
  }

  keeps(point: Vec3): boolean {
    const { inside, seen } = this.vote(point);
    return seen < MIN_SILHOUETTE_VIEWS || inside >= this.keepShare * seen;
  }
}

import { rayDirection, type Mat4 } from './ar';
import type { Vec3 } from './hull';

/**
 * Surfaces the phone's AR tracking found while a room was walked (`walk` pattern): with each
 * photo, a grid of rays from the camera is hit-tested against what ARCore knows (the floor and
 * other planes it detected, and its own feature points), and each hit is kept with the surface's
 * normal. These points come from the tracking itself, in meters, so they hold even where the
 * photos alone give little (a plain floor, a wall with few details); processing on the phone uses
 * them with the points triangulated from the photos (`room-points.ts`). Pure.
 */

/**
 * A point on a surface (session space, meters) and the surface's unit normal there; `o` is where
 * the camera was when it was found, when that was not where the photo it is kept with was taken.
 */
export interface SurfaceHit {
  p: Vec3;
  n: Vec3;
  o?: Vec3;
}

/** Hits kept with one photo at most: those of its own frame and a sample of those since the last photo. */
export const MAX_HITS_PER_PHOTO = 300;

/** The rays of the grid, as shares of the picture across and down: 5 × 7 in a portrait picture. */
export const SURFACE_GRID = { columns: 5, rows: 7 } as const;

/** Where the grid's rays go through the picture (shares of its width and height), row by row. */
export function surfaceGridPoints(grid: { columns: number; rows: number } = SURFACE_GRID): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [];
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.columns; c++) points.push({ x: (c + 0.5) / grid.columns, y: (r + 0.5) / grid.rows });
  }
  return points;
}

/** The grid's ray directions in camera coordinates, for hit tests relative to the viewer. */
export function surfaceGridRays(projection: Mat4, grid = SURFACE_GRID): Vec3[] {
  return surfaceGridPoints(grid).map(({ x, y }) => rayDirection(projection, x, y));
}

/**
 * A hit from the pose WebXR gives a hit test result (a 4 × 4 column-major matrix): its position,
 * and the surface's normal, which is the pose's +Y axis. Null when the matrix is not usable.
 */
export function hitFromMatrix(m: ArrayLike<number>): SurfaceHit | null {
  if (m.length < 16) return null;
  const n: Vec3 = [m[4], m[5], m[6]];
  const length = Math.hypot(n[0], n[1], n[2]);
  const p: Vec3 = [m[12], m[13], m[14]];
  if (!(length > 1e-6) || !p.every(Number.isFinite)) return null;
  return { p, n: [n[0] / length, n[1] / length, n[2] / length] };
}

/** Rounds a hit for storage: tenths of a millimeter and thousandths of the normal are plenty. */
export function compactHit(hit: SurfaceHit): SurfaceHit {
  const r = (v: number, k: number) => Math.round(v * k) / k;
  return {
    p: hit.p.map((v) => r(v, 1e4)) as Vec3,
    n: hit.n.map((v) => r(v, 1e3)) as Vec3,
    ...(hit.o ? { o: hit.o.map((v) => r(v, 1e4)) as Vec3 } : {}),
  };
}

/**
 * Collects the hits of the frames between two photos (each with where the camera was), so a
 * photo keeps the surfaces found while the user walked to it, not only those of its own frame.
 * Keeps an even sample when there are too many.
 */
export class HitCollector {
  private hits: SurfaceHit[] = [];
  private seen = 0;

  /** Adds a frame's hits, found with the camera at `from`. */
  add(hits: readonly SurfaceHit[], from: Vec3) {
    for (const h of hits) {
      this.seen++;
      const kept: SurfaceHit = { p: h.p, n: h.n, o: from };
      if (this.hits.length < MAX_HITS_PER_PHOTO) this.hits.push(kept);
      else {
        // Reservoir sampling: every hit so far is equally likely to be kept.
        const slot = Math.floor(Math.random() * this.seen);
        if (slot < MAX_HITS_PER_PHOTO) this.hits[slot] = kept;
      }
    }
  }

  /** The hits collected since the last call, and starts over. */
  take(): SurfaceHit[] {
    const out = this.hits;
    this.hits = [];
    this.seen = 0;
    return out;
  }
}

/** Reads stored hits from untrusted data (an archive, an old record), dropping malformed ones. */
export function readHits(value: unknown): SurfaceHit[] {
  if (!Array.isArray(value)) return [];
  const vec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));
  return value
    .filter((h): h is SurfaceHit => typeof h === 'object' && h !== null && vec(h.p) && vec(h.n))
    .map((h) => ({
      p: [h.p[0], h.p[1], h.p[2]],
      n: [h.n[0], h.n[1], h.n[2]],
      ...(vec(h.o) ? { o: [h.o[0], h.o[1], h.o[2]] as Vec3 } : {}),
    }));
}

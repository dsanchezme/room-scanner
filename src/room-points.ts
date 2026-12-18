import { arCamera, type ArPlace } from './ar';
import type { Feature } from './features';
import { project, type Camera, type Vec3 } from './hull';
import type { SurfaceHit } from './surface';

/**
 * Points of a room in 3D from photos whose cameras AR tracking placed (`walk` pattern), for
 * processing a room on the phone. Pure.
 *
 * The poses are known, so nothing has to be searched for: a detail seen in one photo lies on a
 * known ray, and in a nearby photo it can only show on that ray's image there, the epipolar
 * line. Each corner (`features.ts`) is looked for along that line only, between 0.3 and 12 m
 * away, and kept when the match is clearly the best and mutual; the two rays are then crossed.
 * A point is dropped when the rays meet at too small an angle (its depth would be a guess) or
 * when it does not land back on both corners.
 *
 * Every point keeps where it was seen from, so the room's layout (`room-layout.ts`) knows the
 * space between the camera and the point was empty.
 */

/** One photo, for triangulation: its pose and the corners found in it at `width × height`. */
export interface PointView {
  place: ArPlace;
  width: number;
  height: number;
  features: readonly Feature[];
}

/**
 * Points with where they were seen from. `normals` are unit vectors, or zero where unknown
 * (triangulated points have none; AR hits do).
 */
export interface RoomCloud {
  points: Float32Array;
  normals: Float32Array;
  origins: Float32Array;
}

export const TRIANGULATION = {
  /** Each photo is paired with up to this many photos taken after it. */
  span: 6,
  /** Fewer meters between two cameras give no depth worth having. */
  minBaseline: 0.08,
  /** Photos looking more than this many degrees apart rarely see the same details. */
  maxViewAngleDeg: 50,
  /** A corner may lie this many pixels off the epipolar line (poses are not perfect). */
  epipolarPx: 2,
  /** The nearest and farthest a point may be, meters. */
  nearM: 0.3,
  farM: 12,
  /** Least angle between the two rays, degrees: below it the depth is too uncertain. */
  minParallaxDeg: 2,
  /** Largest distance, pixels, between a point projected back and its corner. */
  maxReprojectionPx: 2,
  /** Least correlation of two patches, and how much better than the runner-up the best must be. */
  minScore: 0.8,
  ratio: 0.75,
} as const;

const RAD = Math.PI / 180;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The unit ray from a camera through a pixel, in session space. */
export function pixelRay(cam: Camera, px: number, py: number): Vec3 {
  const x = (px - cam.cx) / cam.focal;
  const y = -(py - cam.cy) / cam.focal;
  const d: Vec3 = [
    cam.forward[0] + x * cam.right[0] + y * cam.up[0],
    cam.forward[1] + x * cam.right[1] + y * cam.up[1],
    cam.forward[2] + x * cam.right[2] + y * cam.up[2],
  ];
  const n = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / n, d[1] / n, d[2] / n];
}

/**
 * Where two rays come closest: the middle of the shortest segment between them, with the distance
 * along each ray. Null when they are (nearly) parallel.
 */
export function crossRays(oa: Vec3, da: Vec3, ob: Vec3, db: Vec3): { point: Vec3; ta: number; tb: number } | null {
  const w = sub(oa, ob);
  const b = dot(da, db);
  const d = dot(da, w);
  const e = dot(db, w);
  const denom = 1 - b * b;
  if (denom < 1e-9) return null;
  const ta = (b * e - d) / denom;
  const tb = (e - b * d) / denom;
  const pa: Vec3 = [oa[0] + ta * da[0], oa[1] + ta * da[1], oa[2] + ta * da[2]];
  const pb: Vec3 = [ob[0] + tb * db[0], ob[1] + tb * db[1], ob[2] + tb * db[2]];
  return { point: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2], ta, tb };
}

const correlate = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/** Distance from a point to the segment p→q (2D), and how far along it (0–1) the nearest point is. */
function toSegment(x: number, y: number, px: number, py: number, qx: number, qy: number) {
  const dx = qx - px;
  const dy = qy - py;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - px) * dx + (y - py) * dy) / len2)) : 0;
  return Math.hypot(x - px - t * dx, y - py - t * dy);
}

/** Whether two photos are worth pairing: far enough apart, looking roughly the same way. */
export function pairable(a: Camera, b: Camera, cfg = TRIANGULATION): boolean {
  const baseline = Math.hypot(...sub(a.center, b.center));
  return baseline >= cfg.minBaseline && dot(a.forward, b.forward) >= Math.cos(cfg.maxViewAngleDeg * RAD);
}

/** The points two photos share, triangulated. */
export function triangulatePair(
  a: { cam: Camera; features: readonly Feature[] },
  b: { cam: Camera; features: readonly Feature[] },
  cfg = TRIANGULATION,
): Vec3[] {
  const raysA = a.features.map((f) => pixelRay(a.cam, f.x, f.y));
  // For each corner of A, its best partner in B along its epipolar segment.
  const forward = a.features.map((fa, ia) => {
    const near = project(b.cam, ...along(a.cam.center, raysA[ia], cfg.nearM));
    const far = project(b.cam, ...along(a.cam.center, raysA[ia], cfg.farM));
    if (!near && !far) return null;
    // A segment that starts behind B's camera starts where it comes in front instead.
    const start = near ?? project(b.cam, ...along(a.cam.center, raysA[ia], frontDepth(a.cam.center, raysA[ia], b.cam)));
    const end = far ?? start;
    if (!start || !end) return null;
    let best = -1;
    let first = -Infinity;
    let second = -Infinity;
    b.features.forEach((fb, ib) => {
      if (toSegment(fb.x, fb.y, start.px, start.py, end.px, end.py) > cfg.epipolarPx) return;
      const score = correlate(fa.patch, fb.patch);
      if (score > first) {
        second = first;
        first = score;
        best = ib;
      } else if (score > second) second = score;
    });
    const distinct = second === -Infinity || 1 - first < cfg.ratio * (1 - second);
    return best >= 0 && first >= cfg.minScore && distinct ? { ib: best, score: first } : null;
  });
  // Mutual: a corner of B taken by two corners of A keeps only the better one.
  const owner = new Map<number, { ia: number; score: number }>();
  forward.forEach((m, ia) => {
    if (!m) return;
    const known = owner.get(m.ib);
    if (!known || m.score > known.score) owner.set(m.ib, { ia, score: m.score });
  });
  const out: Vec3[] = [];
  const minCos = Math.cos(cfg.minParallaxDeg * RAD);
  for (const [ib, { ia }] of owner) {
    const fa = a.features[ia];
    const fb = b.features[ib];
    const rb = pixelRay(b.cam, fb.x, fb.y);
    if (dot(raysA[ia], rb) > minCos) continue;
    const met = crossRays(a.cam.center, raysA[ia], b.cam.center, rb);
    if (!met || met.ta < cfg.nearM || met.tb < cfg.nearM || met.ta > cfg.farM) continue;
    const pa = project(a.cam, ...met.point);
    const pb = project(b.cam, ...met.point);
    if (!pa || !pb) continue;
    if (Math.hypot(pa.px - fa.x, pa.py - fa.y) > cfg.maxReprojectionPx) continue;
    if (Math.hypot(pb.px - fb.x, pb.py - fb.y) > cfg.maxReprojectionPx) continue;
    out.push(met.point);
  }
  return out;
}

const along = (o: Vec3, d: Vec3, t: number): Vec3 => [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];

/** The distance along a ray at which it comes 5 cm in front of a camera. */
function frontDepth(o: Vec3, d: Vec3, cam: Camera): number {
  const ahead = dot(d, cam.forward);
  if (ahead <= 1e-6) return Infinity;
  return (0.05 - dot(sub(o, cam.center), cam.forward)) / ahead;
}

/**
 * Points of the whole walk: every photo paired with the next few it can be paired with
 * (`pairable`). `onProgress` gets the share of photos done.
 */
export function triangulateWalk(
  views: readonly PointView[],
  cfg = TRIANGULATION,
  onProgress: (fraction: number) => void = () => {},
): { points: Vec3[]; origins: Vec3[] } {
  const cams = views.map((v) => arCamera(v.place, v.width, v.height));
  const points: Vec3[] = [];
  const origins: Vec3[] = [];
  for (let i = 0; i < views.length; i++) {
    for (let j = i + 1; j <= i + cfg.span && j < views.length; j++) {
      if (!pairable(cams[i], cams[j], cfg)) continue;
      for (const p of triangulatePair(
        { cam: cams[i], features: views[i].features },
        { cam: cams[j], features: views[j].features },
        cfg,
      )) {
        points.push(p);
        origins.push(cams[i].center);
      }
    }
    onProgress((i + 1) / views.length);
  }
  return { points, origins };
}

/** One cloud from triangulated points and the AR hits of each photo (seen from that photo's camera). */
export function mergeCloud(
  triangulated: { points: readonly Vec3[]; origins: readonly Vec3[] },
  hits: readonly { from: Vec3; hits: readonly SurfaceHit[] }[],
): RoomCloud {
  const total = triangulated.points.length + hits.reduce((n, h) => n + h.hits.length, 0);
  const points = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const origins = new Float32Array(total * 3);
  let k = 0;
  triangulated.points.forEach((p, i) => {
    points.set(p, k * 3);
    origins.set(triangulated.origins[i], k * 3);
    k++;
  });
  for (const { from, hits: list } of hits) {
    for (const h of list) {
      points.set(h.p, k * 3);
      normals.set(h.n, k * 3);
      origins.set(h.o ?? from, k * 3);
      k++;
    }
  }
  return { points, normals, origins };
}

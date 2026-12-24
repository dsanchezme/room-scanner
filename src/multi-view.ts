import type { Feature } from './features';
import { project, type Camera, type Vec3 } from './hull';
import type { Manifest } from './export';
import { parsePhotoCamera, type PhotoCamera } from './photo-camera';
import type { ValueMap } from './photo-depth';
import { pairable, triangulatePair } from './room-points';
import { findRoomPlanes, wallDirection, type RoomPlanes } from './room-planes';

/**
 * A room walked with AR measured from its photos' depth, on a PC's browser (a developer test,
 * `views/multi-view-test.ts`). A multi-view model (Depth Anything 3, `multi-view-model.ts`) looks
 * at a few photos together and gives each a depth map. On a synthetic room each map is true to
 * 1 to 3 % once scaled, but the scale changes from photo to photo, and the cameras the model
 * guesses are not good enough to tell it. So ARCore's cameras are used for that:
 *
 * 1. The walk is cut into groups of photos taken one after the other (`groupPhotos`).
 * 2. Details seen in two photos are matched (`photoPairs`, `matchPair`), and every photo's scale
 *    is solved so that both photos put each detail in the same place (`solveScales`).
 * 3. Each pixel goes into the room from ARCore's camera at its depth in meters (`addPoints`).
 * 4. The cloud is thinned so surfaces count by their area (`thinned`), and walls, floor and
 *    ceiling are fitted as the PC engine does (`room-planes.ts`). The sizes are checked against
 *    the tape (`compareWithTape`).
 *
 * The tape never sets the scale: it only judges the result. Pure; the model runs in a worker.
 */

export const MULTI_VIEW = {
  /** Photos the model sees together. */
  groupSize: 8,
  /** The model's patch: both sides of its pictures are multiples of it. */
  patch: 14,
  /** About how many pixels each picture is given (252 × 560, as in the photo depth test). */
  pixels: 141_120,
  /** Photos farther apart than this are not compared, meters. */
  maxBaselineM: 2,
  /** Fewest details that agree for a photo's scale. */
  minMatches: 12,
  /** Times the scales are solved, each with the matches that disagree weighing less. */
  solveRounds: 8,
  /** Share of a group's pixels left out, the ones the model is least sure of. */
  dropShare: 0.3,
  /** Depth steps over this share between neighbouring pixels are an object's edge: left out. */
  edgeShare: 0.05,
  /** Points farther than this are left out, meters. */
  maxDepthM: 8,
  /** One point is kept every this many pixels, each way. */
  stride: 4,
  /** The cloud is thinned to one point per cube this big, meters... */
  cubeM: 0.03,
  /** ...that holds at least this many. */
  cubePoints: 3,
  /** Fewest photos with a camera for a room. */
  minPhotos: 8,
} as const;

export const SIDES = ['length', 'width', 'height'] as const;
export type Side = (typeof SIDES)[number];
/** Sizes in meters; null where unknown. */
export type Sizes = Record<Side, number | null>;

export type WalkErrorCode = 'notCapture' | 'notWalk' | 'fewPhotos';

export class WalkError extends Error {
  constructor(readonly code: WalkErrorCode) {
    super(code);
    this.name = 'WalkError';
  }
}

export interface WalkPhoto {
  file: string;
  width: number;
  height: number;
  camera: PhotoCamera;
}

export interface Walk {
  photos: WalkPhoto[];
  /** Photos in the archive that cannot be used: no camera, no file, or another size. */
  skipped: number;
  /** The tape's values, meters. */
  tape: Sizes;
}

/** Reads a walked room's archive (`export.ts`, unzipped; untrusted). Throws `WalkError`. */
export function readWalk(files: Record<string, Uint8Array>): Walk {
  let manifest: Partial<Manifest> | null;
  try {
    manifest = JSON.parse(new TextDecoder().decode(files['manifest.json'])) as Partial<Manifest> | null;
  } catch {
    throw new WalkError('notCapture');
  }
  if (manifest?.app !== 'room-scanner' || !Array.isArray(manifest.shots)) throw new WalkError('notCapture');
  if (manifest.capture?.pattern !== 'walk') throw new WalkError('notWalk');
  const posed = manifest.shots.flatMap((s): WalkPhoto[] => {
    if (!s || typeof s.file !== 'string' || !Object.hasOwn(files, s.file)) return [];
    if (!(s.width > 0) || !(s.height > 0)) return [];
    const camera = parsePhotoCamera(s.camera, s.width, s.height);
    return camera?.source === 'ar' ? [{ file: s.file, width: s.width, height: s.height, camera }] : [];
  });
  // The model takes pictures of one size: the first photo's, which a walk keeps throughout.
  const photos = posed.filter((p) => p.width === posed[0].width && p.height === posed[0].height);
  if (photos.length < MULTI_VIEW.minPhotos) throw new WalkError('fewPhotos');
  const measures = Array.isArray(manifest.measures) ? manifest.measures : [];
  const taped = (key: Side) => {
    const cm = measures.find((m) => m?.key === key)?.valueCm;
    return typeof cm === 'number' && Number.isFinite(cm) && cm > 0 ? cm / 100 : null;
  };
  return {
    photos,
    skipped: manifest.shots.length - photos.length,
    tape: { length: taped('length'), width: taped('width'), height: taped('height') },
  };
}

/** The size pictures are given to the model: the photo's shape, in whole patches. */
export function modelSize(width: number, height: number, cfg = MULTI_VIEW): { width: number; height: number } {
  const k = Math.sqrt(cfg.pixels / (width * height));
  const whole = (v: number) => Math.max(1, Math.round((v * k) / cfg.patch)) * cfg.patch;
  return { width: whole(width), height: whole(height) };
}

/** Cuts photos 0 to n − 1, in order, into groups of at most `size`, as even as possible: [from, to). */
export function groupPhotos(n: number, size: number = MULTI_VIEW.groupSize): [number, number][] {
  const count = Math.ceil(n / size);
  return Array.from({ length: count }, (_, i) => [Math.round((i * n) / count), Math.round(((i + 1) * n) / count)]);
}

const quantile = (sorted: ArrayLike<number>, q: number) => sorted[Math.round(q * (sorted.length - 1))];

/** The photo's camera at another picture size, as the triangulation takes it. */
export function cameraAtSize(
  photo: Pick<WalkPhoto, 'width' | 'height' | 'camera'>,
  width: number,
  height: number,
): Camera {
  const { rotation: r, center, fx, fy, cx, cy } = photo.camera;
  const [kx, ky] = [width / photo.width, height / photo.height];
  return {
    center,
    right: [r[0], r[1], r[2]],
    up: [-r[3], -r[4], -r[5]],
    forward: [r[6], r[7], r[8]],
    focal: (fx * kx + fy * ky) / 2,
    cx: cx * kx,
    cy: cy * ky,
    width,
    height,
  };
}

/** Two photos worth comparing: near each other, looking roughly the same way. */
export function photoPairs(cams: readonly Camera[], cfg = MULTI_VIEW): [number, number][] {
  const pairs: [number, number][] = [];
  for (let i = 0; i < cams.length; i++) {
    for (let j = i + 1; j < cams.length; j++) {
      const apart = Math.hypot(...cams[i].center.map((v, k) => v - cams[j].center[k]));
      if (apart <= cfg.maxBaselineM && pairable(cams[i], cams[j])) pairs.push([i, j]);
    }
  }
  return pairs;
}

/** One detail seen in photos `i` and `j`: where it shows in each (shares of the picture). */
export interface Match {
  i: number;
  j: number;
  at: [number, number];
  to: [number, number];
  /** Its distance by ARCore's cameras alone, meters: only to weigh near and far details alike. */
  depthM: number;
}

/** The details two photos share, found along their epipolar lines (`room-points.ts`). */
export function matchPair(
  views: readonly { cam: Camera; features: readonly Feature[] }[],
  [i, j]: readonly [number, number],
): Match[] {
  const [a, b] = [views[i], views[j]];
  return triangulatePair(a, b).flatMap((point) => {
    const [p, q] = [project(a.cam, ...point), project(b.cam, ...point)];
    if (!p || !q) return [];
    const share = (at: { px: number; py: number }, cam: Camera): [number, number] => [
      at.px / cam.width,
      at.py / cam.height,
    ];
    return [{ i, j, at: share(p, a.cam), to: share(q, b.cam), depthM: (p.depth + q.depth) / 2 }];
  });
}

/** The depth map's value at a point (shares of the picture), or null outside it or where it has none. */
function depthAt(map: ValueMap, [x, y]: readonly [number, number]): number | null {
  const [px, py] = [Math.floor(x * map.width), Math.floor(y * map.height)];
  if (px < 0 || py < 0 || px >= map.width || py >= map.height) return null;
  const d = map.data[py * map.width + px];
  return d > 0 && Number.isFinite(d) ? d : null;
}

/** From a camera to a point of its photo at depth 1, in the room's directions. */
function towards(cam: Camera, [x, y]: readonly [number, number]): Vec3 {
  const right = (x * cam.width - cam.cx) / cam.focal;
  const up = -(y * cam.height - cam.cy) / cam.focal;
  return [0, 1, 2].map((k) => cam.forward[k] + right * cam.right[k] + up * cam.up[k]) as Vec3;
}

/**
 * Every photo's scale (meters per unit of its depth map), all solved together; null for photos
 * with too few details that agree.
 *
 * A detail seen in two photos is one point of the room, so from both cameras, each at its own
 * depth times its own scale, it must land on the same place: three equations, linear in the two
 * scales, with ARCore's distance between the cameras giving the meters. Solved over the whole
 * walk, the small errors of single poses average out, where a scale per photo would keep them.
 * Least squares, solved again a few times with the matches that disagree weighing less and less.
 */
export function solveScales(
  cams: readonly Camera[],
  depths: readonly ValueMap[],
  matches: readonly Match[],
  cfg = MULTI_VIEW,
): (number | null)[] {
  const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const rows = matches.flatMap((m) => {
    const [da, db] = [depthAt(depths[m.i], m.at), depthAt(depths[m.j], m.to)];
    if (da == null || db == null) return [];
    const a = towards(cams[m.i], m.at).map((v) => v * da) as Vec3;
    const b = towards(cams[m.j], m.to).map((v) => v * db) as Vec3;
    const between = cams[m.j].center.map((v, k) => v - cams[m.i].center[k]) as Vec3;
    return [{ i: m.i, j: m.j, a, b, between, near: 1 / m.depthM ** 2, weight: 1, error: 0 }];
  });
  const n = cams.length;
  let scales: Float64Array = new Float64Array(n);
  for (let round = 0; round < cfg.solveRounds; round++) {
    const matrix = Array.from({ length: n }, () => new Float64Array(n));
    const right = new Float64Array(n);
    for (const { i, j, a, b, between, near, weight } of rows) {
      const w = near * weight;
      matrix[i][i] += w * dot(a, a);
      matrix[j][j] += w * dot(b, b);
      matrix[i][j] -= w * dot(a, b);
      matrix[j][i] -= w * dot(a, b);
      right[i] += w * dot(a, between);
      right[j] -= w * dot(b, between);
    }
    scales = solveSymmetric(matrix, right);
    for (const row of rows) {
      const off = [0, 1, 2].map((k) => scales[row.i] * row.a[k] - scales[row.j] * row.b[k] - row.between[k]) as Vec3;
      row.error = Math.sqrt(dot(off, off) * row.near);
    }
    const errors = Float64Array.from(rows, (r) => r.error).sort();
    // Tukey's weights: nothing past five times the middle error (never under 2 % of the distance).
    const limit = Math.max(0.02, 5 * (errors.length ? quantile(errors, 0.5) : 0));
    for (const row of rows) row.weight = Math.max(0, 1 - (row.error / limit) ** 2) ** 2;
  }
  const agreeing = new Float64Array(n);
  for (const { i, j, weight } of rows) {
    if (weight < 0.25) continue;
    agreeing[i]++;
    agreeing[j]++;
  }
  return Array.from(scales, (s, i) => (agreeing[i] >= cfg.minMatches && s > 0 ? s : null));
}

/** Solves a symmetric positive system by Cholesky; unknowns no equation holds come out 0. */
function solveSymmetric(matrix: Float64Array[], right: Float64Array): Float64Array {
  const n = right.length;
  const l = matrix.map((row) => Float64Array.from(row));
  const x = Float64Array.from(right);
  for (let c = 0; c < n; c++) {
    // A hair on the diagonal keeps photos without matches from dividing by zero.
    let d = l[c][c] * (1 + 1e-9) + 1e-9;
    for (let k = 0; k < c; k++) d -= l[c][k] ** 2;
    l[c][c] = Math.sqrt(Math.max(d, 1e-12));
    for (let r = c + 1; r < n; r++) {
      let v = l[r][c];
      for (let k = 0; k < c; k++) v -= l[r][k] * l[c][k];
      l[r][c] = v / l[c][c];
    }
  }
  for (let r = 0; r < n; r++) {
    for (let k = 0; k < r; k++) x[r] -= l[r][k] * x[k];
    x[r] /= l[r][r];
  }
  for (let r = n - 1; r >= 0; r--) {
    for (let k = r + 1; k < n; k++) x[r] -= l[k][r] * x[k];
    x[r] /= l[r][r];
  }
  return x;
}

/** A group's depth with the share of pixels the model is least sure of set to 0 (no depth). */
export function sureDepth(depth: Float32Array, confidence: ArrayLike<number>, cfg = MULTI_VIEW): Float32Array {
  const some: number[] = [];
  for (let i = 0; i < confidence.length; i += 7) some.push(confidence[i]);
  const least = quantile(
    some.sort((a, b) => a - b),
    cfg.dropShare,
  );
  return depth.map((d, i) => (confidence[i] >= least ? d : 0));
}

/** Adds one photo's points to `out` (x y z interleaved, meters in the AR session's space, Y up). */
export function addPoints(
  out: number[],
  photo: Pick<WalkPhoto, 'width' | 'height' | 'camera'>,
  depth: ValueMap,
  scale: number,
  cfg = MULTI_VIEW,
) {
  const { rotation: r, center: c, fx, fy, cx, cy } = photo.camera;
  const { data, width, height } = depth;
  for (let y = cfg.stride >> 1; y < height - 1; y += cfg.stride) {
    for (let x = cfg.stride >> 1; x < width - 1; x += cfg.stride) {
      const i = y * width + x;
      const d = data[i];
      if (!(d > 0) || d * scale > cfg.maxDepthM) continue;
      const step = Math.max(Math.abs(data[i + 1] - d), Math.abs(data[i + width] - d));
      if (!(step <= cfg.edgeShare * d)) continue;
      // The pixel's place in the photo, then along the lens to camera coordinates (y down, z forward).
      const z = d * scale;
      const px = ((((x + 0.5) * photo.width) / width - cx) / fx) * z;
      const py = ((((y + 0.5) * photo.height) / height - cy) / fy) * z;
      for (let k = 0; k < 3; k++) out.push(r[k] * px + r[3 + k] * py + r[6 + k] * z + c[k]);
    }
  }
}

export interface MeasuredRoom {
  /** The turn about Y that puts the room's long side along X, radians. */
  yaw: number;
  planes: RoomPlanes;
  /** Between the fitted planes; null where one of the two was not found (never guessed). */
  sizes: Sizes;
}

/** Points turned about Y so that the direction `yaw` runs along X. */
export function turned(points: ArrayLike<number>, yaw: number): Float32Array {
  const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
  const out = new Float32Array(points.length);
  for (let i = 0; i + 2 < points.length; i += 3) {
    out[i] = c * points[i] + s * points[i + 2];
    out[i + 1] = points[i + 1];
    out[i + 2] = -s * points[i] + c * points[i + 2];
  }
  return out;
}

/**
 * One point per small cube that holds at least a few. A surface near the phone fills many more
 * pixels than a far one; thinned, each counts by its area, so a wall seen from across the room is
 * not lost among nearer ones, and stray points go.
 */
export function thinned(points: ArrayLike<number>, cfg = MULTI_VIEW): Float32Array {
  const cubes = new Map<string, number[]>();
  for (let i = 0; i + 2 < points.length; i += 3) {
    const key = [0, 1, 2].map((k) => Math.floor(points[i + k] / cfg.cubeM)).join();
    const sum = cubes.get(key);
    if (sum) {
      for (let k = 0; k < 3; k++) sum[k] += points[i + k];
      sum[3]++;
    } else cubes.set(key, [points[i], points[i + 1], points[i + 2], 1]);
  }
  const out: number[] = [];
  for (const [x, y, z, n] of cubes.values()) if (n >= cfg.cubePoints) out.push(x / n, y / n, z / n);
  return new Float32Array(out);
}

/** The room's length, width and height between its walls, floor and ceiling. */
export function measureRoom(cloud: ArrayLike<number>): MeasuredRoom {
  const points = thinned(cloud);
  const between = (side: RoomPlanes['x']) => (side.low && side.high ? side.high.position - side.low.position : null);
  let yaw = wallDirection(points);
  let planes = findRoomPlanes(turned(points, yaw));
  if ((between(planes.z) ?? 0) > (between(planes.x) ?? 0)) {
    yaw += Math.PI / 2;
    planes = findRoomPlanes(turned(points, yaw));
  }
  return {
    yaw,
    planes,
    sizes: {
      length: between(planes.x),
      width: between(planes.z),
      height: between({ low: planes.floor, high: planes.ceiling }),
    },
  };
}

export interface TapeCheck {
  side: Side;
  found: number | null;
  tape: number | null;
  /** Found minus tape, meters; null when either is missing. */
  error: number | null;
}

/**
 * Each size next to the tape's. The longer taped side is matched to the longer one found: which
 * one the user called length does not matter. That needs both sides found and taped; with one
 * missing there is no telling which side the other is, so neither gets a difference.
 */
export function compareWithTape(found: Sizes, tape: Sizes): TapeCheck[] {
  const swapped = tape.length != null && tape.width != null && tape.width > tape.length;
  const taped: Sizes = swapped ? { ...tape, length: tape.width, width: tape.length } : tape;
  const sidesKnown = [found.length, found.width, tape.length, tape.width].every((v) => v != null);
  return SIDES.map((side) => {
    const [f, m] = [found[side], taped[side]];
    const comparable = f != null && m != null && (side === 'height' || sidesKnown);
    return { side, found: f, tape: m, error: comparable ? f - m : null };
  });
}

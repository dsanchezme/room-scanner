import type { Camera, Vec3 } from './hull';
import { expRot, mul, type Rot } from './turntable';

/**
 * The scan mat: a printed sheet with a ring of square markers (ArUco MIP 36h12) around a free
 * middle where the object stands. Each marker's place on the sheet is known to the millimeter,
 * so a photo that shows a few of them says exactly where the camera was, and how big things
 * are, whatever the object looks like: a plain block of butter is as easy as a patterned mug.
 * The sheet can lie on a table while the user walks round it, or turn on a plate in front of a
 * still phone: what counts is where the camera was as seen from the sheet. Pure.
 *
 * Mat frame (meters): origin in the middle of the sheet, X along the sheet's width (to the
 * right as printed), Y up out of the paper, Z down the page as printed. That is the frame of
 * `hull.ts` (X east, Y up, Z south) with the sheet's top edge to the north.
 *
 * Camera frame (as in COLMAP and OpenCV): x right, y down, z forward. A pose is
 * camera-from-mat: x_cam = R · x_mat + t.
 */

export type MatPaper = 'a4' | 'letter';
export const MAT_PAPERS: readonly MatPaper[] = ['a4', 'letter'];

/** Cells across a marker: a 6 × 6 code inside a one-cell black border. */
export const MARKER_CELLS = 8;
/** Dictionary of the markers (js-aruco2 name). */
export const MARKER_DICTIONARY = 'ARUCO_MIP_36h12';

/** One marker of the mat: its id and the top-left corner of its black square as printed (meters from the sheet's top-left). */
export interface MatMarker {
  id: number;
  u: number;
  v: number;
}

export interface MatLayout {
  paper: MatPaper;
  /** Sheet size (portrait), meters. */
  width: number;
  height: number;
  /** Side of a marker's black square, meters. */
  marker: number;
  markers: readonly MatMarker[];
  /** Free middle of the sheet for the object, meters from the sheet's top-left. */
  free: { u0: number; v0: number; u1: number; v1: number };
}

/** Distance from the paper's edge to the markers: most printers leave 5 mm blank. */
const MARGIN = 0.012;
/** Side of a marker: 3.5 mm cells, detectable from about 60 cm with a phone's video. */
const MARKER = 0.028;
/** Least gap between two markers, so the detector tells them apart. */
const MIN_GAP = 0.006;
/** First marker id of each paper: the ids tell which sheet the photos show. */
const FIRST_ID: Record<MatPaper, number> = { a4: 0, letter: 30 };
/** Sheet sizes, meters. */
const PAPER_SIZE: Record<MatPaper, { width: number; height: number }> = {
  a4: { width: 0.21, height: 0.297 },
  letter: { width: 0.2159, height: 0.2794 },
};

/** Evenly spread starts of markers along one side of the sheet. */
function along(length: number): number[] {
  const usable = length - 2 * MARGIN;
  const n = Math.floor((usable + MIN_GAP) / (MARKER + MIN_GAP));
  const gap = (usable - n * MARKER) / (n - 1);
  return Array.from({ length: n }, (_, i) => MARGIN + i * (MARKER + gap));
}

/** A ring of markers round the sheet, numbered clockwise from the top-left corner. */
function ringLayout(paper: MatPaper): MatLayout {
  const { width, height } = PAPER_SIZE[paper];
  const us = along(width);
  const vs = along(height);
  const spots: [number, number][] = [
    ...us.map((u): [number, number] => [u, vs[0]]),
    ...vs.slice(1, -1).map((v): [number, number] => [us[us.length - 1], v]),
    ...[...us].reverse().map((u): [number, number] => [u, vs[vs.length - 1]]),
    ...[...vs.slice(1, -1)].reverse().map((v): [number, number] => [us[0], v]),
  ];
  return {
    paper,
    width,
    height,
    marker: MARKER,
    markers: spots.map(([u, v], i) => ({ id: FIRST_ID[paper] + i, u, v })),
    free: { u0: us[0] + MARKER, v0: vs[0] + MARKER, u1: us[us.length - 1], v1: vs[vs.length - 1] },
  };
}

export const MAT_LAYOUTS: Record<MatPaper, MatLayout> = { a4: ringLayout('a4'), letter: ringLayout('letter') };

/** A point of the sheet (meters from its top-left) in the mat frame. */
export const sheetToMat = (layout: MatLayout, u: number, v: number): Vec3 => [
  u - layout.width / 2,
  0,
  v - layout.height / 2,
];

/**
 * The four corners of a marker's black square in the mat frame, in the order the detector
 * reports them: clockwise as printed, from the top-left corner of the marker's code.
 */
export function markerCorners(layout: MatLayout, marker: MatMarker): [Vec3, Vec3, Vec3, Vec3] {
  const s = layout.marker;
  const { u, v } = marker;
  return [
    sheetToMat(layout, u, v),
    sheetToMat(layout, u + s, v),
    sheetToMat(layout, u + s, v + s),
    sheetToMat(layout, u, v + s),
  ];
}

/** A marker found in a photo: its id and its four corners (pixels), in `markerCorners` order. */
export interface MatSighting {
  id: number;
  corners: [number, number][];
}

/** One photo: its size in pixels and the markers found in it. */
export interface MatView {
  width: number;
  height: number;
  sightings: readonly MatSighting[];
}

/** The sheet most markers of the photos belong to, or null when none is seen. */
export function layoutOf(views: readonly Pick<MatView, 'sightings'>[]): MatLayout | null {
  let best: MatLayout | null = null;
  let bestCount = 0;
  for (const layout of Object.values(MAT_LAYOUTS)) {
    const ids = new Set(layout.markers.map((m) => m.id));
    const count = views.reduce((n, view) => n + view.sightings.filter((s) => ids.has(s.id)).length, 0);
    if (count > bestCount) [best, bestCount] = [layout, count];
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Small linear algebra.

type Mat3 = Rot;

function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[pivot][c])) pivot = r;
    if (Math.abs(m[pivot][c]) < 1e-14) return null;
    [m[c], m[pivot]] = [m[pivot], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = m[r][c] / m[c][c];
      for (let k2 = c; k2 <= n; k2++) m[r][k2] -= k * m[c][k2];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** Least squares: x minimizing |A x − b|, through the normal equations. */
function leastSquares(rows: number[][], b: number[]): number[] | null {
  const n = rows[0].length;
  const ata = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const atb = new Array<number>(n).fill(0);
  rows.forEach((row, r) => {
    for (let i = 0; i < n; i++) {
      atb[i] += row[i] * b[r];
      for (let j = 0; j < n; j++) ata[i][j] += row[i] * row[j];
    }
  });
  return solveLinear(ata, atb);
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

function det3(m: Mat3): number {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}

function inverseTranspose(m: Mat3): Mat3 {
  const d = det3(m);
  // Cofactor matrix divided by the determinant is the inverse transposed.
  return [
    (m[4] * m[8] - m[5] * m[7]) / d,
    -(m[3] * m[8] - m[5] * m[6]) / d,
    (m[3] * m[7] - m[4] * m[6]) / d,
    -(m[1] * m[8] - m[2] * m[7]) / d,
    (m[0] * m[8] - m[2] * m[6]) / d,
    -(m[0] * m[7] - m[1] * m[6]) / d,
    (m[1] * m[5] - m[2] * m[4]) / d,
    -(m[0] * m[5] - m[2] * m[3]) / d,
    (m[0] * m[4] - m[1] * m[3]) / d,
  ];
}

/** The rotation closest to `m` (polar decomposition by Newton's iteration). */
export function nearestRotation(m: Mat3): Mat3 {
  let r = [...m] as Mat3;
  for (let i = 0; i < 30; i++) {
    const it = inverseTranspose(r);
    const next = r.map((v, k) => (v + it[k]) / 2) as Mat3;
    const change = next.reduce((s, v, k) => s + Math.abs(v - r[k]), 0);
    r = next;
    if (change < 1e-12) break;
  }
  return r;
}

// ---------------------------------------------------------------------------------------------
// Homographies and poses. Image points are normalized: (pixel − image center) / longer side,
// so a focal length is a share of the photo's longer side and the same for every photo size.

export type Homography = [number, number, number, number, number, number, number, number, number];

/**
 * The homography taking sheet points (X, Z of the mat frame) to image points, from four or
 * more pairs: direct linear transform on centered and scaled points (Hartley), so it stays
 * well conditioned. Null if the points do not pin it down.
 */
export function fitHomography(
  plane: readonly [number, number][],
  image: readonly [number, number][],
): Homography | null {
  if (plane.length < 4 || plane.length !== image.length) return null;
  const normalizer = (pts: readonly [number, number][]) => {
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const spread = pts.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / pts.length || 1;
    const k = Math.SQRT2 / spread;
    return { k, mx, my, apply: (p: [number, number]): [number, number] => [(p[0] - mx) * k, (p[1] - my) * k] };
  };
  const np = normalizer(plane);
  const ni = normalizer(image);
  const rows: number[][] = [];
  const rhs: number[] = [];
  plane.forEach((p, i) => {
    const [x, y] = np.apply(p);
    const [u, v] = ni.apply(image[i]);
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    rhs.push(u);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(v);
  });
  const h = leastSquares(rows, rhs);
  if (!h) return null;
  const hn: Mat3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  // H = Ti⁻¹ · Hn · Tp
  const tp: Mat3 = [np.k, 0, -np.k * np.mx, 0, np.k, -np.k * np.my, 0, 0, 1];
  const tiInv: Mat3 = [1 / ni.k, 0, ni.mx, 0, 1 / ni.k, ni.my, 0, 0, 1];
  return mul(mul(tiInv, hn), tp) as Homography;
}

/**
 * The focal length (share of the longer side) a homography implies, for a camera with square
 * pixels centered on the photo (Zhang's two constraints, solved together). Null when the sheet
 * is seen nearly square-on, where the focal length cannot be told from the distance.
 */
export function focalFromHomography(h: Homography): number | null {
  const [h11, h12, , h21, h22, , h31, h32] = h;
  const a1 = h11 * h12 + h21 * h22;
  const b1 = h31 * h32;
  const a2 = h11 * h11 + h21 * h21 - h12 * h12 - h22 * h22;
  const b2 = h31 * h31 - h32 * h32;
  const denominator = a1 * a1 + a2 * a2;
  if (denominator < 1e-18) return null;
  const w = -(a1 * b1 + a2 * b2) / denominator; // 1 / f²
  if (!(w > 0)) return null;
  const f = 1 / Math.sqrt(w);
  return Number.isFinite(f) ? f : null;
}

export interface MatPose {
  /** Camera-from-mat rotation, row-major. */
  r: Rot;
  /** Camera-from-mat translation, meters. */
  t: Vec3;
}

/** The pose a homography gives for a known focal length (share of the longer side). */
export function poseFromHomography(h: Homography, focal: number): MatPose | null {
  // B = K⁻¹ H; its columns are λ·(R's first column, R's third column, t): the sheet is Y = 0.
  const b = [h[0] / focal, h[1] / focal, h[2] / focal, h[3] / focal, h[4] / focal, h[5] / focal, h[6], h[7], h[8]];
  const c0: Vec3 = [b[0], b[3], b[6]];
  const c2: Vec3 = [b[1], b[4], b[7]];
  const ct: Vec3 = [b[2], b[5], b[8]];
  const n0 = norm(c0);
  const n2 = norm(c2);
  if (n0 < 1e-12 || n2 < 1e-12) return null;
  let lambda = 2 / (n0 + n2);
  if (ct[2] * lambda < 0) lambda = -lambda; // the sheet is in front of the camera
  const x: Vec3 = [c0[0] * lambda, c0[1] * lambda, c0[2] * lambda];
  const z: Vec3 = [c2[0] * lambda, c2[1] * lambda, c2[2] * lambda];
  const y = cross(z, x);
  const r = nearestRotation([x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]);
  return { r, t: [ct[0] * lambda, ct[1] * lambda, ct[2] * lambda] };
}

/** Normalized image point of a mat point, or null behind the camera. */
export function projectMat(pose: MatPose, focal: number, p: Vec3): [number, number] | null {
  const { r, t } = pose;
  const x = r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + t[0];
  const y = r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + t[1];
  const z = r[6] * p[0] + r[7] * p[1] + r[8] * p[2] + t[2];
  if (z <= 1e-9) return null;
  return [(focal * x) / z, (focal * y) / z];
}

/** Squared reprojection errors of point pairs (normalized units); behind the camera counts as far off. */
function residuals(pose: MatPose, focal: number, world: readonly Vec3[], image: readonly [number, number][]): number[] {
  const out: number[] = [];
  world.forEach((p, i) => {
    const q = projectMat(pose, focal, p);
    if (!q) out.push(1, 1);
    else out.push(q[0] - image[i][0], q[1] - image[i][1]);
  });
  return out;
}

const sumSquares = (values: readonly number[]) => values.reduce((s, v) => s + v * v, 0);

/** A small turn `w` (axis × angle) and shift `d` applied to a pose. */
function nudge(pose: MatPose, w: Vec3, d: Vec3): MatPose {
  return { r: mul(expRot(w), pose.r), t: [pose.t[0] + d[0], pose.t[1] + d[1], pose.t[2] + d[2]] };
}

/**
 * Refines a pose by Levenberg–Marquardt on the reprojection error of the point pairs; the
 * focal length stays fixed. Six unknowns, numeric derivatives: cheap for a few dozen corners.
 */
export function refinePose(
  start: MatPose,
  focal: number,
  world: readonly Vec3[],
  image: readonly [number, number][],
  iterations = 15,
): MatPose {
  let pose = start;
  let error = sumSquares(residuals(pose, focal, world, image));
  let damping = 1e-3;
  const eps = 1e-6;
  for (let it = 0; it < iterations; it++) {
    const base = residuals(pose, focal, world, image);
    const columns: number[][] = [];
    for (let k = 0; k < 6; k++) {
      const delta = [0, 0, 0, 0, 0, 0];
      delta[k] = eps;
      const moved = residuals(
        nudge(pose, [delta[0], delta[1], delta[2]], [delta[3], delta[4], delta[5]]),
        focal,
        world,
        image,
      );
      columns.push(moved.map((v, i) => (v - base[i]) / eps));
    }
    const jtj = Array.from({ length: 6 }, (_, i) =>
      Array.from({ length: 6 }, (_, j) => columns[i].reduce((s, v, n) => s + v * columns[j][n], 0)),
    );
    const jtr = columns.map((col) => -col.reduce((s, v, n) => s + v * base[n], 0));
    let improved = false;
    for (let tries = 0; tries < 8 && !improved; tries++) {
      const damped = jtj.map((row, i) => row.map((v, j) => (i === j ? v * (1 + damping) + 1e-12 : v)));
      const step = solveLinear(damped, jtr);
      if (!step) break;
      const candidate = nudge(pose, [step[0], step[1], step[2]], [step[3], step[4], step[5]]);
      const candidateError = sumSquares(residuals(candidate, focal, world, image));
      if (candidateError < error) {
        [pose, error, improved] = [candidate, candidateError, true];
        damping = Math.max(1e-7, damping / 10);
      } else {
        damping *= 10;
      }
    }
    if (!improved) break;
  }
  return pose;
}

/** Normalized point of a pixel in a `width × height` photo. */
export const normalizePixel = (width: number, height: number, [x, y]: [number, number]): [number, number] => {
  const side = Math.max(width, height);
  return [(x - width / 2) / side, (y - height / 2) / side];
};

/** The sightings of a photo as point pairs, keeping only markers of the layout. */
function pairsOf(layout: MatLayout, view: MatView) {
  const byId = new Map(layout.markers.map((m) => [m.id, m]));
  const seen = new Set<number>();
  const markers: { id: number; world: Vec3[]; image: [number, number][] }[] = [];
  for (const s of view.sightings) {
    const marker = byId.get(s.id);
    // A marker found twice is a misread: trust neither.
    if (!marker || s.corners.length !== 4) continue;
    if (seen.has(s.id)) {
      const i = markers.findIndex((m) => m.id === s.id);
      if (i >= 0) markers.splice(i, 1);
      continue;
    }
    seen.add(s.id);
    markers.push({
      id: s.id,
      world: markerCorners(layout, marker),
      image: s.corners.map((c) => normalizePixel(view.width, view.height, c)),
    });
  }
  return markers;
}

/** Fewest markers for a photo to be placed: one alone is too small to trust. */
export const MIN_MARKERS = 2;
/** A placed photo's corners must reproject within this (share of the longer side: ~4 px on 1280 px). */
export const MAX_RMS = 0.003;
/** Focal lengths searched, as a share of the photo's longer side (fields of view of about 45° to 95°). */
const FOCAL_RANGE: readonly [number, number] = [0.45, 1.2];
/** Typical phone main camera (about 66° along the longer side) [ESTIMATED]: used when nothing better is known. */
export const DEFAULT_FOCAL = 0.77;

/** A photo placed on the mat. */
export interface PlacedView {
  pose: MatPose;
  /** Root-mean-square reprojection error of its corners, normalized units. */
  rms: number;
  /** Markers used. */
  markers: number;
}

/**
 * Places one photo for a known focal length: homography, pose, refinement, then a marker that
 * still disagrees (a misread, a curled corner) is dropped and the rest refit. Null if fewer than
 * `MIN_MARKERS` agree.
 */
export function placeView(layout: MatLayout, view: MatView, focal: number): PlacedView | null {
  let markers = pairsOf(layout, view);
  while (markers.length >= MIN_MARKERS) {
    const world = markers.flatMap((m) => m.world);
    const image = markers.flatMap((m) => m.image);
    const h = fitHomography(
      world.map((p) => [p[0], p[2]]),
      image,
    );
    const start = h && poseFromHomography(h, focal);
    if (!start) return null;
    const pose = refinePose(start, focal, world, image);
    const perMarker = markers.map((m) => Math.sqrt(sumSquares(residuals(pose, focal, m.world, m.image)) / 4));
    const rms = Math.sqrt(sumSquares(residuals(pose, focal, world, image)) / world.length);
    const worst = perMarker.indexOf(Math.max(...perMarker));
    if (rms <= MAX_RMS) return { pose, rms, markers: markers.length };
    markers = markers.filter((_, i) => i !== worst);
  }
  return null;
}

/** Total squared error of every photo placed with `focal`; photos that cannot be placed add a fixed penalty. */
function captureError(layout: MatLayout, views: readonly MatView[], focal: number): number {
  let total = 0;
  for (const view of views) {
    const placed = placeView(layout, view, focal);
    total += placed ? placed.rms * placed.rms : MAX_RMS * MAX_RMS * 4;
  }
  return total;
}

/** Minimum of a one-dimensional function on [a, b] by golden-section search. */
function goldenMin(f: (x: number) => number, a: number, b: number, iterations: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = f(c);
  let fd = f(d);
  for (let i = 0; i < iterations; i++) {
    if (fc < fd) {
      [b, d, fd] = [d, c, fc];
      c = b - g * (b - a);
      fc = f(c);
    } else {
      [a, c, fc] = [c, d, fd];
      d = a + g * (b - a);
      fd = f(d);
    }
  }
  return (a + b) / 2;
}

/** Median, or null for no values. */
function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Least tilt of the sheet (degrees from square-on) for a photo's focal length estimate to count. */
const MIN_TILT_DEG = 25;

/** Every photo of a capture placed on the mat, with the lens they share. */
export interface MatSolution {
  layout: MatLayout;
  /** Focal length, share of the photos' longer side. */
  focal: number;
  /** For each photo, in order: where it was taken from, or null if the mat could not place it. */
  views: (PlacedView | null)[];
}

/**
 * Places every photo of a capture on the mat. The lens is shared (one phone camera): each
 * tilted view of the sheet gives an estimate of its focal length, their median starts a search
 * for the focal length that makes all photos agree best, and every photo is then placed with it.
 * Null when no photo shows the mat.
 */
export function solveMat(views: readonly MatView[]): MatSolution | null {
  const layout = layoutOf(views);
  if (!layout) return null;
  const estimates: number[] = [];
  for (const view of views) {
    const markers = pairsOf(layout, view);
    if (markers.length < MIN_MARKERS) continue;
    const world = markers.flatMap((m) => m.world);
    const h = fitHomography(
      world.map((p) => [p[0], p[2]]),
      markers.flatMap((m) => m.image),
    );
    const f = h && focalFromHomography(h);
    if (!f || f < FOCAL_RANGE[0] || f > FOCAL_RANGE[1]) continue;
    const pose = poseFromHomography(h, f);
    if (pose && tiltDeg(pose) >= MIN_TILT_DEG) estimates.push(f);
  }
  const guess = median(estimates) ?? DEFAULT_FOCAL;
  const usable = views.filter((v) => pairsOf(layout, v).length >= MIN_MARKERS);
  // Refine on a sample of the photos: the focal length is one number, a dozen views pin it.
  const sample = usable.filter((_, i) => i % Math.max(1, Math.floor(usable.length / 12)) === 0);
  const focal = sample.length
    ? goldenMin(
        (f) => captureError(layout, sample, f),
        Math.max(FOCAL_RANGE[0], guess * 0.8),
        Math.min(FOCAL_RANGE[1], guess * 1.2),
        18,
      )
    : guess;
  return { layout, focal, views: views.map((view) => placeView(layout, view, focal)) };
}

/** Angle between the camera's viewing direction and the sheet's normal, degrees (0 = square-on, from above). */
export function tiltDeg(pose: MatPose): number {
  // The mat's up axis (0, 1, 0) in camera axes is R's second column; looking straight down it is (0, 0, −1).
  const upZ = pose.r[7];
  return (Math.acos(Math.min(1, Math.max(-1, -upZ))) * 180) / Math.PI;
}

/** Camera center in the mat frame: −Rᵀ t. */
export function cameraCenter(pose: MatPose): Vec3 {
  const { r, t } = pose;
  return [
    -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]),
    -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]),
    -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]),
  ];
}

/**
 * Where the camera is round the mat, in the terms of the orbit capture (`orbit.ts`): the heading
 * it looks along towards the middle of the sheet (clockwise from the sheet's top edge, as a
 * compass heading from north), and its height as a pitch (negative: looking down). With the
 * mat, these come from the photo itself, so they are right even when the mat turns instead of
 * the user walking.
 */
export function viewAngles(pose: MatPose): { headingDeg: number; pitchDeg: number; distance: number } {
  const [x, y, z] = cameraCenter(pose);
  const ground = Math.hypot(x, z);
  const headingDeg = ((((Math.atan2(-x, z) * 180) / Math.PI) % 360) + 360) % 360;
  return {
    headingDeg,
    pitchDeg: -(Math.atan2(y, ground) * 180) / Math.PI,
    distance: Math.hypot(x, y, z),
  };
}

/** Camera pairs closer than this on the mat (meters) say little about the scale. */
const MIN_BASELINE = 0.05;

/**
 * Meters per unit of another reconstruction of the same photos (the PC engine's COLMAP model),
 * from where both put the cameras: the median ratio of the distances between pairs of cameras.
 * Rotation and offset do not matter. Null with fewer than 3 cameras or no usable pair.
 */
export function scaleFromCenters(pairs: readonly { model: Vec3; mat: Vec3 }[]): number | null {
  if (pairs.length < 3) return null;
  const ratios: number[] = [];
  const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const meters = dist(pairs[i].mat, pairs[j].mat);
      const units = dist(pairs[i].model, pairs[j].model);
      if (meters >= MIN_BASELINE && units > 1e-9) ratios.push(meters / units);
    }
  }
  return median(ratios);
}

/** The camera of a placed photo in the form `hull.ts` uses, for a `width × height` image. */
export function matCamera(pose: MatPose, focal: number, width: number, height: number): Camera {
  const { r } = pose;
  return {
    center: cameraCenter(pose),
    right: [r[0], r[1], r[2]],
    up: [-r[3], -r[4], -r[5]],
    forward: [r[6], r[7], r[8]],
    focal: focal * Math.max(width, height),
    cx: width / 2,
    cy: height / 2,
    width,
    height,
  };
}

/** Where one frame was taken from on the mat: what the outline tool needs to take the mat out of an outline. */
export interface MatPlace {
  paper: MatPaper;
  pose: MatPose;
  /** Focal length, share of the frame's longer side. */
  focal: number;
}

/** Focal length estimates kept by the live tracker. */
const TRACKED_ESTIMATES = 25;

/**
 * Follows the camera round the mat during the capture, from the markers in preview frames. The
 * lens is not known yet: each tilted view adds an estimate of the focal length, and their median
 * is used. Enough for the guidance; the photos are placed again, all together, when processed.
 */
export class MatTracker {
  private readonly estimates: number[] = [];
  layout: MatLayout | null = null;

  get focal(): number {
    return median(this.estimates) ?? DEFAULT_FOCAL;
  }

  /** Where the camera is round the mat in this frame, or null if the mat is not seen well enough. */
  update(view: MatView): (ReturnType<typeof viewAngles> & { place: MatPlace }) | null {
    this.layout = layoutOf([view]) ?? this.layout;
    if (!this.layout) return null;
    const placed = placeView(this.layout, view, this.focal);
    if (!placed) return null;
    const place: MatPlace = { paper: this.layout.paper, pose: placed.pose, focal: this.focal };
    const markers = pairsOf(this.layout, view);
    const h = fitHomography(
      markers.flatMap((m) => m.world).map((p) => [p[0], p[2]]),
      markers.flatMap((m) => m.image),
    );
    const f = h && focalFromHomography(h);
    if (f && f >= FOCAL_RANGE[0] && f <= FOCAL_RANGE[1] && tiltDeg(placed.pose) >= MIN_TILT_DEG) {
      this.estimates.push(f);
      if (this.estimates.length > TRACKED_ESTIMATES) this.estimates.shift();
    }
    return { ...viewAngles(placed.pose), place };
  }
}

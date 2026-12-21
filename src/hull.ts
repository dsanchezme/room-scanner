/**
 * Shape from silhouettes (visual hull) for processing a scanned object on the phone. Pure.
 *
 * The orbit capture (`orbit.ts`) already says where each photo was taken from: the camera
 * always faces the object, so its compass heading says where around the object the user stood
 * and its pitch says at which height. With the object cut out of each photo (a mask), every
 * photo rules out the space outside the object's outline; what no photo rules out is the
 * object's shape. That needs no feature matching, so it fits a mid-range phone.
 *
 * Frame: X east, Y up, Z south, the object near the origin; distances in units of the walk
 * radius of the first ring (the scale comes later, from the tape). A camera's right axis is
 * level (people hold the phone upright, as the PC engine also assumes).
 *
 * Phone sensors are not exact: the compass drifts near metal and people do not walk a perfect
 * circle. `calibrate` therefore refines what the sensors cannot give or get wrong (the camera's
 * field of view, the radius of each ring, each photo's heading) by making the photos agree with
 * each other, and drops photos that still disagree (a bad mask, a blurred frame).
 */

export type Vec3 = [number, number, number];

/** A binary image: 1 where the object is. Row-major, `width * height` bytes. */
export interface Mask {
  width: number;
  height: number;
  data: Uint8Array;
}

/** One photo as the hull needs it: where the camera looked from, and the object's outline. */
export interface HullView {
  headingDeg: number;
  pitchDeg: number;
  /** Orbit ring index (0 = chest height); photos of one ring share a walk radius. */
  ring: number;
  mask: Mask;
}

/** What `calibrate` refines. */
export interface HullParams {
  /** Field of view along the photo's longer side, degrees. */
  fovDeg: number;
  /** Walk radius of each ring, by ring index, relative to ring 0. */
  ringRadius: number[];
  /**
   * Height of the point each ring's photos aim at, relative to ring 0's. People center what
   * they see, and from above they see mostly the top, so that point moves up and down by ring.
   */
  ringAimY: number[];
  /** Correction of each view's compass heading, degrees. */
  headingOffsetDeg: number[];
}

/** A pinhole camera in hull coordinates; pixels are those of the image it was made for. */
export interface Camera {
  center: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  focal: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
}

/** A cube of voxels centered on the origin. */
export interface Grid {
  n: number;
  half: number;
}

/** Field of view of a typical phone main camera along the long side [ESTIMATED]: the start of the search. */
export const DEFAULT_FOV_DEG = 66;
/** A voxel stays when at least this share of the photos that see it agree it is inside. */
export const KEEP_SHARE = 0.85;
/** A view whose outline agrees less than this with the others is left out. */
export const MIN_VIEW_AGREEMENT = 0.5;

const RAD = Math.PI / 180;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const ringCount = (views: readonly HullView[]) => Math.max(1, ...views.map((v) => v.ring + 1));

export const defaultParams = (views: readonly HullView[]): HullParams => ({
  fovDeg: DEFAULT_FOV_DEG,
  ringRadius: Array.from({ length: ringCount(views) }, () => 1),
  ringAimY: Array.from({ length: ringCount(views) }, () => 0),
  headingOffsetDeg: views.map(() => 0),
});

/** Camera axes from a compass heading (clockwise from north) and a pitch (negative = down). */
export function cameraAxes(headingDeg: number, pitchDeg: number): { forward: Vec3; right: Vec3; up: Vec3 } {
  const h = headingDeg * RAD;
  const p = pitchDeg * RAD;
  const forward: Vec3 = [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
  const right: Vec3 = [Math.cos(h), 0, Math.sin(h)];
  // up = right × forward
  const up: Vec3 = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return { forward, right, up };
}

/** Center of the object's pixels, or null for an empty mask. */
export function maskCentroid(mask: Mask): { x: number; y: number; count: number } | null {
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (!mask.data[y * mask.width + x]) continue;
      sx += x + 0.5;
      sy += y + 0.5;
      count++;
    }
  }
  return count ? { x: sx / count, y: sy / count, count } : null;
}

/**
 * The camera of view `index`: oriented as the sensors say, and the ring's walk radius back from
 * the ring's aim point, since the capture asks to keep the object in the middle of the screen.
 */
export function makeCamera(view: HullView, index: number, params: HullParams): Camera {
  const { width, height } = view.mask;
  const axes = cameraAxes(view.headingDeg + (params.headingOffsetDeg[index] ?? 0), view.pitchDeg);
  const focal = Math.max(width, height) / 2 / Math.tan((params.fovDeg * RAD) / 2);
  const r = params.ringRadius[view.ring] ?? 1;
  const aimY = params.ringAimY[view.ring] ?? 0;
  const f = axes.forward;
  return {
    ...axes,
    center: [-f[0] * r, aimY - f[1] * r, -f[2] * r],
    focal,
    cx: width / 2,
    cy: height / 2,
    width,
    height,
  };
}

/** The same camera for an image of another size (same field of view). */
export function resizeCamera(cam: Camera, width: number, height: number): Camera {
  const k = Math.max(width, height) / Math.max(cam.width, cam.height);
  return {
    ...cam,
    focal: cam.focal * k,
    cx: (cam.cx * width) / cam.width,
    cy: (cam.cy * height) / cam.height,
    width,
    height,
  };
}

/** Pixel of a point, with its depth along the camera axis; null behind the camera. */
export function project(
  cam: Camera,
  x: number,
  y: number,
  z: number,
): { px: number; py: number; depth: number } | null {
  const v: Vec3 = [x - cam.center[0], y - cam.center[1], z - cam.center[2]];
  const depth = dot(v, cam.forward);
  if (depth <= 1e-6) return null;
  return {
    px: cam.cx + (cam.focal * dot(v, cam.right)) / depth,
    py: cam.cy - (cam.focal * dot(v, cam.up)) / depth,
    depth,
  };
}

/** Grows the object by `radius` pixels (square neighbourhood), so a voxel that touches it counts. */
export function dilate(mask: Mask, radius: number): Mask {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return mask;
  const { width: w, height: h } = mask;
  const rows = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let on = 0;
      for (let dx = Math.max(0, x - r); dx <= Math.min(w - 1, x + r) && !on; dx++) on = mask.data[y * w + dx];
      rows[y * w + x] = on;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let on = 0;
      for (let dy = Math.max(0, y - r); dy <= Math.min(h - 1, y + r) && !on; dy++) on = rows[dy * w + x];
      out[y * w + x] = on;
    }
  }
  return { width: w, height: h, data: out };
}

/** Halves a mask's size until its longer side is at most `maxSide`; a pixel is on if any source pixel is. */
export function downsample(mask: Mask, maxSide: number): Mask {
  let m = mask;
  while (Math.max(m.width, m.height) > maxSide) {
    const w = Math.ceil(m.width / 2);
    const h = Math.ceil(m.height / 2);
    const data = new Uint8Array(w * h);
    for (let y = 0; y < m.height; y++) {
      for (let x = 0; x < m.width; x++) if (m.data[y * m.width + x]) data[(y >> 1) * w + (x >> 1)] = 1;
    }
    m = { width: w, height: h, data };
  }
  return m;
}

/**
 * Half size of a cube around the origin that holds the object: the widest outline, seen from its
 * camera's distance, with a margin; never so big that it reaches the cameras.
 */
export function gridHalfSize(views: readonly Pick<HullView, 'mask'>[], cams: readonly Camera[]): number {
  let reach = 0;
  let nearest = Infinity;
  cams.forEach((cam, i) => {
    const mask = views[i].mask;
    const c = maskCentroid(mask);
    const distance = Math.hypot(...cam.center);
    nearest = Math.min(nearest, distance);
    if (!c) return;
    let widest = 0;
    for (let y = 0; y < mask.height; y++) {
      for (let x = 0; x < mask.width; x++) {
        if (mask.data[y * mask.width + x]) widest = Math.max(widest, Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y));
      }
    }
    reach = Math.max(reach, distance * Math.sin(Math.atan(widest / cam.focal)));
  });
  return Math.min(reach * 1.25, nearest * 0.85) || nearest * 0.5;
}

export const voxelSize = (grid: Grid) => (2 * grid.half) / grid.n;
export const voxelCenter = (grid: Grid, i: number) => -grid.half + (i + 0.5) * voxelSize(grid);

/**
 * For every voxel, the share of the photos that see it which have it inside the object's
 * outline (0 when fewer than `minViews` see it). Masks are grown by `grow` of a voxel's size in pixels.
 * Index: x + n·(y + n·z).
 */
export function carve(
  views: readonly Pick<HullView, 'mask'>[],
  cams: readonly Camera[],
  grid: Grid,
  minViews = 3,
  /** Share of a voxel's size the masks are grown by. */
  grow = 0.5,
): Float32Array {
  const { n } = grid;
  const step = voxelSize(grid);
  const masks = views.map((v, i) => dilate(v.mask, (cams[i].focal * step * grow) / Math.hypot(...cams[i].center)));
  const inside = new Uint16Array(n * n * n);
  const seen = new Uint16Array(n * n * n);
  const coord = Float64Array.from({ length: n }, (_, i) => voxelCenter(grid, i));
  cams.forEach((cam, v) => {
    const mask = masks[v];
    const { width: w, height: h } = mask;
    const [ox, oy, oz] = cam.center;
    const { right: r, up: u, forward: f, focal, cx, cy } = cam;
    for (let k = 0; k < n; k++) {
      const dz = coord[k] - oz;
      for (let j = 0; j < n; j++) {
        const dy = coord[j] - oy;
        const base = n * (j + n * k);
        for (let i = 0; i < n; i++) {
          const dx = coord[i] - ox;
          const depth = dx * f[0] + dy * f[1] + dz * f[2];
          if (depth <= 1e-6) continue;
          const px = Math.floor(cx + (focal * (dx * r[0] + dy * r[1] + dz * r[2])) / depth);
          const py = Math.floor(cy - (focal * (dx * u[0] + dy * u[1] + dz * u[2])) / depth);
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          seen[base + i]++;
          if (mask.data[py * w + px]) inside[base + i]++;
        }
      }
    }
  });
  const share = new Float32Array(n * n * n);
  for (let i = 0; i < share.length; i++) share[i] = seen[i] >= minViews ? inside[i] / seen[i] : 0;
  return share;
}

/** Centers of the voxels kept (share ≥ `keep`), x y z interleaved. */
export function keptVoxels(share: Float32Array, grid: Grid, keep = KEEP_SHARE): Float32Array {
  const { n } = grid;
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        if (share[i + n * (j + n * k)] >= keep)
          out.push(voxelCenter(grid, i), voxelCenter(grid, j), voxelCenter(grid, k));
      }
    }
  }
  return Float32Array.from(out);
}

/** The hull drawn into a view, each voxel no larger than its own projection. */
function drawHull(cam: Camera, width: number, height: number, voxels: Float32Array, step: number): Uint8Array {
  const drawn = new Uint8Array(width * height);
  for (let p = 0; p < voxels.length; p += 3) {
    const hit = project(cam, voxels[p], voxels[p + 1], voxels[p + 2]);
    if (!hit) continue;
    const r = (cam.focal * step * 0.5) / hit.depth;
    const x0 = Math.max(0, Math.round(hit.px - r));
    const x1 = Math.min(width, Math.round(hit.px + r));
    const y0 = Math.max(0, Math.round(hit.py - r));
    const y1 = Math.min(height, Math.round(hit.py + r));
    for (let y = y0; y < y1; y++) if (x1 > x0) drawn.fill(1, y * width + x0, y * width + x1);
  }
  return drawn;
}

/** Share of the pixels set in `a` that are also set in `b` (0 when `a` is empty). */
function shareIn(a: Uint8Array, b: Uint8Array): number {
  let both = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue;
    total++;
    if (b[i]) both++;
  }
  return total ? both / total : 0;
}

/**
 * Share of a view's outline that the hull covers when drawn into that view. A hull carved with
 * wrong camera parameters loses parts that some views do see, so this drops; drawing each voxel
 * no larger than its own projection keeps a fat drawing from hiding that.
 */
export function agreement(mask: Mask, cam: Camera, voxels: Float32Array, step: number): number {
  return shareIn(mask.data, drawHull(cam, mask.width, mask.height, voxels, step));
}

/**
 * Share of the hull, drawn into a view, that the view's outline covers. With exact cameras a low
 * value means the outline itself missed part of the object (a poor segmentation), which would
 * cut that part off every other view's hull.
 */
export function outlineCovers(mask: Mask, cam: Camera, voxels: Float32Array, step: number): number {
  return shareIn(drawHull(cam, mask.width, mask.height, voxels, step), mask.data);
}

/**
 * Lining up the photos of an AR capture with each other (`alignViews`). AR tracking places each
 * photo in meters but wanders by a centimeter or two over a capture [ESTIMATED], which at 30–40 cm
 * from a small object is tens of pixels: a strict hull of those cameras is cut down by every photo
 * that is a little off (a 12 cm block came out 9 cm with 1.5 cm of wander). Each round carves a
 * tolerant hull, draws it into every photo, finds the shift that makes the drawing overlap the
 * photo's outline best, and moves that photo's camera sideways by as much; the rounds go from
 * small masks and a wide search to finer ones.
 */
export const ALIGN = {
  rounds: [
    { side: 128, reach: 0.1, keep: 0.6 },
    { side: 128, reach: 0.04, keep: 0.75 },
    { side: 256, reach: 0.02, keep: 0.85 },
  ],
  grid: 48,
  /** Coarse search step while the reach is wider than this many pixels. */
  coarseFrom: 4,
} as const;

export interface Alignment {
  cams: Camera[];
  /** How far each camera was moved, meters. */
  moved: number[];
  /** Overlap (intersection over union) of each outline with the last round's hull drawn into its photo, once moved. */
  fit: number[];
}

/** Pixels set in a mask, as indices. */
function setPixels(data: Uint8Array): Int32Array {
  let count = 0;
  for (let i = 0; i < data.length; i++) if (data[i]) count++;
  const out = new Int32Array(count);
  for (let i = 0, k = 0; i < data.length; i++) if (data[i]) out[k++] = i;
  return out;
}

/** Intersection over union of a mask's pixels with a drawing shifted by (sx, sy) pixels. */
function shiftedOverlap(
  maskPixels: Int32Array,
  drawn: Uint8Array,
  drawnCount: number,
  width: number,
  height: number,
  sx: number,
  sy: number,
): number {
  let both = 0;
  for (let k = 0; k < maskPixels.length; k++) {
    const i = maskPixels[k];
    const x = (i % width) - sx;
    const y = ((i / width) | 0) - sy;
    if (x >= 0 && y >= 0 && x < width && y < height && drawn[y * width + x]) both++;
  }
  const union = maskPixels.length + drawnCount - both;
  return union ? both / union : 0;
}

/** The shift (pixels) of the drawing that overlaps the mask best, within `reach`, and that overlap. */
function bestShift(mask: Mask, drawn: Uint8Array, reach: number): { sx: number; sy: number; fit: number } {
  const pixels = setPixels(mask.data);
  let drawnCount = 0;
  for (let i = 0; i < drawn.length; i++) drawnCount += drawn[i];
  const score = (sx: number, sy: number) => shiftedOverlap(pixels, drawn, drawnCount, mask.width, mask.height, sx, sy);
  let best = { sx: 0, sy: 0, fit: score(0, 0) };
  const look = (cx: number, cy: number, r: number, step: number) => {
    for (let sy = cy - r; sy <= cy + r; sy += step) {
      for (let sx = cx - r; sx <= cx + r; sx += step) {
        const fit = score(sx, sy);
        // Ties keep the smaller shift: no reason to move a camera that fits as well where it is.
        if (fit > best.fit + 1e-9) best = { sx, sy, fit };
      }
    }
  };
  if (reach > ALIGN.coarseFrom) {
    const step = 2;
    look(0, 0, Math.ceil(reach / step) * step, step);
    look(best.sx, best.sy, 1, 1);
  } else look(0, 0, reach, 1);
  return best;
}

/**
 * Moves each camera sideways (along its own right and up axes) so its photo's outline lines up
 * with the hull of all the photos (`ALIGN`). Cameras must look at an object near the origin,
 * inside a cube of half size `half`. The moves' mean is taken out, so the object stays where the
 * cameras put it (the surface found under it still lines up).
 */
export function alignViews(views: readonly Pick<HullView, 'mask'>[], cams: readonly Camera[], half: number): Alignment {
  let current = cams.map((c) => ({ ...c, center: [...c.center] as Vec3 }));
  const moved = cams.map((): Vec3 => [0, 0, 0]);
  const fit = cams.map(() => 0);
  for (const round of ALIGN.rounds) {
    const small = views.map((v) => ({ mask: downsample(v.mask, round.side) }));
    const scams = current.map((c, i) => resizeCamera(c, small[i].mask.width, small[i].mask.height));
    const grid = { n: ALIGN.grid, half };
    const voxels = keptVoxels(carve(small, scams, grid, 3, 1), grid, round.keep);
    if (!voxels.length) break;
    const step = voxelSize(grid);
    const shifts = scams.map((cam, i) => {
      const { mask } = small[i];
      const drawn = drawHull(cam, mask.width, mask.height, voxels, step);
      const reach = Math.max(1, Math.round(round.reach * Math.max(mask.width, mask.height)));
      const best = bestShift(mask, drawn, reach);
      fit[i] = best.fit;
      // The object's distance along the camera's axis: pixels there to meters.
      const depth = Math.max(1e-6, -dot(cam.center, cam.forward));
      const toMeters = depth / cam.focal;
      // A camera moved right sees the object move left, one moved up sees it move down (py grows).
      const along = (axis: Vec3, by: number): Vec3 => [axis[0] * by, axis[1] * by, axis[2] * by];
      const r = along(cam.right, -best.sx * toMeters);
      const u = along(cam.up, best.sy * toMeters);
      return [r[0] + u[0], r[1] + u[1], r[2] + u[2]] as Vec3;
    });
    const mean = [0, 1, 2].map((k) => shifts.reduce((sum, d) => sum + d[k], 0) / shifts.length);
    current = current.map((c, i) => {
      const d = shifts[i].map((v, k) => v - mean[k]) as Vec3;
      for (let k = 0; k < 3; k++) moved[i][k] += d[k];
      return { ...c, center: [c.center[0] + d[0], c.center[1] + d[1], c.center[2] + d[2]] as Vec3 };
    });
  }
  return { cams: current, moved: moved.map((d) => Math.hypot(...d)), fit };
}

export interface Evaluation {
  /** Mean agreement over the views. */
  score: number;
  perView: number[];
  voxels: Float32Array;
}

/** Builds the hull with `params` and measures how well every view agrees with it. */
export function evaluate(views: readonly HullView[], params: HullParams, n = 40, keep = KEEP_SHARE): Evaluation {
  const cams = views.map((v, i) => makeCamera(v, i, params));
  const grid = { n, half: gridHalfSize(views, cams) };
  const voxels = keptVoxels(carve(views, cams, grid), grid, keep);
  if (!voxels.length) return { score: 0, perView: views.map(() => 0), voxels };
  const step = voxelSize(grid);
  const perView = views.map((v, i) => agreement(v.mask, cams[i], voxels, step));
  return { score: perView.reduce((a, b) => a + b, 0) / perView.length, perView, voxels };
}

export interface Calibration {
  params: HullParams;
  /** Agreement of each view with the final hull. */
  agreement: number[];
  /** Views kept for the final hull (agreement ≥ MIN_VIEW_AGREEMENT). */
  kept: boolean[];
}

/** Carving used while calibrating: strict, so wrong parameters show as uncovered outlines. */
const CALIBRATION_KEEP = 0.95;
const CALIBRATION_GRID = 40;
/** Search steps of each pass, coarse to fine. */
const PASSES = [
  { aim: [-0.2, -0.1, 0, 0.1, 0.2], radius: [0.8, 0.9, 1, 1.1, 1.25], fov: [-8, -4, 0, 4, 8] },
  { aim: [-0.05, -0.025, 0, 0.025, 0.05], radius: [0.95, 1, 1.05], fov: [-3, 0, 3] },
  { aim: [-0.02, 0, 0.02], radius: [0.97, 1, 1.03], fov: [-1.5, 0, 1.5] },
];
const HEADING_STEPS = [
  [-12, -8, -4, 0, 4, 8, 12],
  [-2, -1, 0, 1, 2],
];
const MIN_FOV = 45;
const MAX_FOV = 85;

/**
 * Refines each ring's aim height and radius, the field of view and each photo's heading so the
 * photos agree with each other (`agreement`), by coordinate descent from coarse to fine steps.
 * `onStep` reports progress (0–1). Masks should be small (about 100 px): the hull is rebuilt
 * many times.
 */
export function calibrate(
  views: readonly HullView[],
  onStep: (fraction: number) => void = () => {},
  /** A field of view already known (another set of photos from the same camera): kept as it is. */
  knownFovDeg: number | null = null,
): Calibration {
  let params = { ...defaultParams(views), ...(knownFovDeg != null ? { fovDeg: knownFovDeg } : {}) };
  const rings = params.ringRadius
    .map((_, ring) => ring)
    .filter((ring) => ring > 0 && views.some((v) => v.ring === ring));
  const totalSteps = PASSES.length * (1 + 2 * rings.length) + HEADING_STEPS.length;
  let done = 0;
  const tick = () => onStep(Math.min(1, ++done / totalSteps));
  const score = (p: HullParams) => evaluate(views, p, CALIBRATION_GRID, CALIBRATION_KEEP).score;
  let best = score(params);

  const pick = (candidates: HullParams[]) => {
    for (const candidate of candidates) {
      const s = score(candidate);
      if (s > best + 1e-9) [best, params] = [s, candidate];
    }
    tick();
  };
  const withRing = (list: number[], ring: number, value: number) => list.map((x, i) => (i === ring ? value : x));

  for (const pass of PASSES) {
    for (const ring of rings) {
      const aim = params.ringAimY[ring];
      pick(
        pass.aim.filter((d) => d !== 0).map((d) => ({ ...params, ringAimY: withRing(params.ringAimY, ring, aim + d) })),
      );
      const radius = params.ringRadius[ring];
      pick(
        pass.radius
          .filter((k) => k !== 1)
          .map((k) => ({ ...params, ringRadius: withRing(params.ringRadius, ring, radius * k) })),
      );
    }
    const fov = params.fovDeg;
    if (knownFovDeg != null) {
      tick();
      continue;
    }
    pick(
      pass.fov
        .map((d) => fov + d)
        .filter((f) => f !== fov && f >= MIN_FOV && f <= MAX_FOV)
        .map((fovDeg) => ({ ...params, fovDeg })),
    );
  }

  // Each photo's heading: small turns against the hull of all photos, every view at once.
  for (const steps of HEADING_STEPS) {
    const cams = views.map((v, i) => makeCamera(v, i, params));
    const grid = { n: CALIBRATION_GRID, half: gridHalfSize(views, cams) };
    const voxels = keptVoxels(carve(views, cams, grid), grid, CALIBRATION_KEEP);
    const step = voxelSize(grid);
    if (voxels.length) {
      const offsets = views.map((v, i) => {
        let chosen = { offset: params.headingOffsetDeg[i], score: -1 };
        for (const d of steps) {
          const offset = params.headingOffsetDeg[i] + d;
          const turned = { ...params, headingOffsetDeg: withRing(params.headingOffsetDeg, i, offset) };
          const s = agreement(v.mask, makeCamera(v, i, turned), voxels, step);
          if (s > chosen.score + 1e-9) chosen = { offset, score: s };
        }
        return chosen.offset;
      });
      const turned = { ...params, headingOffsetDeg: offsets };
      const s = score(turned);
      if (s >= best) [best, params] = [s, turned];
    }
    tick();
  }

  const final = evaluate(views, params, CALIBRATION_GRID, CALIBRATION_KEEP);
  return { params, agreement: final.perView, kept: final.perView.map((a) => a >= MIN_VIEW_AGREEMENT) };
}

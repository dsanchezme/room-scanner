import type { Mask, Vec3 } from '../src/hull';
import { MARKER_CELLS, type MatLayout, type MatPose } from '../src/mat';
import { markerCode } from '../src/mat-detect';

/**
 * Made-up photos of an object on the scan mat, for the mat tests: the printed sheet (its real
 * markers) on a table, a plain box standing in the middle, seen by a pinhole camera from a
 * chosen place. Mat frame as in `mat.ts` (meters, Y up). Each pixel averages 2 × 2 rays, so
 * edges are soft like a photo's.
 */

export interface SolidBox {
  min: Vec3;
  max: Vec3;
  color: [number, number, number];
}

/** A plain, single-colour block, about the size of a pack of butter: 12 × 6 × 6 cm. */
export const BUTTER: SolidBox = { min: [-0.06, 0, -0.03], max: [0.06, 0.06, 0.03], color: [236, 214, 120] };

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(...a);
  return [a[0] / n, a[1] / n, a[2] / n];
};

/**
 * A camera at `headingDeg` round the mat (as `viewAngles` reports it), `pitchDeg` (negative:
 * looking down) and `distance` from `target`, looking at `target`, held level.
 */
export function poseLookingAt(headingDeg: number, pitchDeg: number, distance: number, target: Vec3): MatPose {
  const h = (headingDeg * Math.PI) / 180;
  const p = (pitchDeg * Math.PI) / 180;
  // Looking along heading h: forward = (sin h · cos p, sin p, −cos h · cos p), as in hull.ts.
  const forward: Vec3 = [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
  const center: Vec3 = [
    target[0] - forward[0] * distance,
    target[1] - forward[1] * distance,
    target[2] - forward[2] * distance,
  ];
  const right = unit(cross(forward, [0, 1, 0]));
  const down = cross(forward, right);
  const r = [...right, ...down, ...forward] as MatPose['r'];
  const t: Vec3 = [
    -(r[0] * center[0] + r[1] * center[1] + r[2] * center[2]),
    -(r[3] * center[0] + r[4] * center[1] + r[5] * center[2]),
    -(r[6] * center[0] + r[7] * center[1] + r[8] * center[2]),
  ];
  return { r, t };
}

function hitBox(o: Vec3, d: Vec3, b: SolidBox): { t: number; axis: number } | null {
  let t0 = 0;
  let t1 = Infinity;
  let axis = 0;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-12) {
      if (o[a] < b.min[a] || o[a] > b.max[a]) return null;
      continue;
    }
    let ta = (b.min[a] - o[a]) / d[a];
    let tb = (b.max[a] - o[a]) / d[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    if (ta > t0) [t0, axis] = [ta, a];
    t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return { t: t0, axis };
}

export interface MatPhoto {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  /** Where the box is, as the outline a perfect segmentation would give. */
  mask: Mask;
  /** Where the sheet shows (not hidden by the box): what an outline that also took the mat would add. */
  sheet: Mask;
}

/** Renders the mat, the table round it and `boxes` from `pose`, with `focal` a share of the longer side. */
export function renderMatPhoto(
  layout: MatLayout,
  pose: MatPose,
  focal: number,
  width: number,
  height: number,
  boxes: readonly SolidBox[] = [BUTTER],
): MatPhoto {
  const codes = new Map(layout.markers.map((m) => [m.id, markerCode(m.id)]));
  const { r, t } = pose;
  const center: Vec3 = [
    -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]),
    -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]),
    -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]),
  ];
  const f = focal * Math.max(width, height);
  const cell = layout.marker / MARKER_CELLS;
  const shade = [0.95, 1, 0.8]; // faces along X, Y (top) and Z

  const sample = (px: number, py: number): { rgb: [number, number, number]; object: boolean; sheet?: boolean } => {
    const dc: Vec3 = [(px - width / 2) / f, (py - height / 2) / f, 1];
    // World direction: Rᵀ · dc.
    const d: Vec3 = [
      r[0] * dc[0] + r[3] * dc[1] + r[6] * dc[2],
      r[1] * dc[0] + r[4] * dc[1] + r[7] * dc[2],
      r[2] * dc[0] + r[5] * dc[1] + r[8] * dc[2],
    ];
    let nearest: { t: number; axis: number; box: SolidBox } | null = null;
    for (const box of boxes) {
      const hit = hitBox(center, d, box);
      if (hit && (!nearest || hit.t < nearest.t)) nearest = { ...hit, box };
    }
    if (nearest) {
      const k = shade[nearest.axis];
      return { rgb: nearest.box.color.map((c) => Math.round(c * k)) as [number, number, number], object: true };
    }
    if (d[1] >= 0) return { rgb: [200, 205, 210], object: false }; // a wall far away
    const tp = -center[1] / d[1];
    const u = center[0] + d[0] * tp + layout.width / 2;
    const v = center[2] + d[2] * tp + layout.height / 2;
    if (u < 0 || v < 0 || u > layout.width || v > layout.height) {
      // The table: wood-like stripes.
      const stripe = Math.sin(u * 180) * 12;
      return { rgb: [130 + stripe, 95 + stripe, 60 + stripe], object: false };
    }
    for (const m of layout.markers) {
      const cx = Math.floor((u - m.u) / cell);
      const cy = Math.floor((v - m.v) / cell);
      if (cx < 0 || cy < 0 || cx >= MARKER_CELLS || cy >= MARKER_CELLS) continue;
      const inner = cx > 0 && cy > 0 && cx < MARKER_CELLS - 1 && cy < MARKER_CELLS - 1;
      const white = inner && codes.get(m.id)![(cy - 1) * (MARKER_CELLS - 2) + (cx - 1)];
      return { rgb: white ? [235, 235, 235] : [25, 25, 25], object: false, sheet: true };
    }
    return { rgb: [235, 235, 235], object: false, sheet: true };
  };

  const data = new Uint8ClampedArray(width * height * 4);
  const mask = new Uint8Array(width * height);
  const sheet = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0];
      let objectHits = 0;
      let sheetHits = 0;
      for (const [ox, oy] of [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ]) {
        const s = sample(x + ox, y + oy);
        for (let c = 0; c < 3; c++) sum[c] += s.rgb[c];
        if (s.object) objectHits++;
        if (s.sheet) sheetHits++;
      }
      const i = (y * width + x) * 4;
      data[i] = sum[0] / 4;
      data[i + 1] = sum[1] / 4;
      data[i + 2] = sum[2] / 4;
      data[i + 3] = 255;
      mask[y * width + x] = objectHits >= 2 ? 1 : 0;
      sheet[y * width + x] = sheetHits >= 2 ? 1 : 0;
    }
  }
  return { width, height, data, mask: { width, height, data: mask }, sheet: { width, height, data: sheet } };
}

/**
 * A photo as a phone's preview gives it: `blur` passes of a 3 × 3 box blur, noise of up to
 * `noise` levels (fixed seed), and a dim, warm light.
 */
export function phonePreview(photo: MatPhoto, blur: number, noise: number): MatPhoto {
  const { width: w, height: h } = photo;
  let src = Float32Array.from(photo.data);
  for (let pass = 0; pass < blur; pass++) {
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          let n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              const yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
              sum += src[(yy * w + xx) * 4 + c];
              n++;
            }
          }
          out[(y * w + x) * 4 + c] = sum / n;
        }
      }
    }
    src = out;
  }
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  const light = [0.75, 0.65, 0.5];
  const data = new Uint8ClampedArray(src.length);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (src[i] + random() * noise) * light[i % 4];
  return { ...photo, data };
}

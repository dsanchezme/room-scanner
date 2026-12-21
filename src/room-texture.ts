import type { Camera, Vec3 } from './hull';
import { project } from './hull';
import type { RgbaImage } from './phone-object';

/**
 * Pictures of a room's flat surfaces (each wall, the floor, the ceiling) made from the photos, as
 * if each surface were photographed straight on: for each small square of the surface the photos
 * that see it best (most head-on, closest, not hidden behind another wall) are looked up and the
 * middle of their three colors is kept, so a person or a chair that shows in one photo only
 * does not stay on the wall. They become the model's textures and are what doors and windows are
 * looked for in (`room-openings.ts`). Pure; everything is in the model frame (`room-layout.ts`).
 */

/** A photo in the model frame. */
export interface TextureView {
  cam: Camera;
  image: RgbaImage;
}

/** A wall as a vertical rectangle from `a` to `b` on the floor (x z), the room on its left. */
export interface WallRect {
  a: [number, number];
  b: [number, number];
  /** Its highest point above the floor (meters). */
  height: number;
  /** Under a sloping ceiling: the wall's height at `a` and at `b` (meters); its top runs straight between them. */
  top?: [number, number];
}

/** How high a wall reaches `s` meters along it from `a` (its top, straight between its ends when it slopes). */
export function wallTopAt(wall: WallRect, s: number): number {
  if (!wall.top) return wall.height;
  const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]) || 1;
  const k = Math.max(0, Math.min(1, s / length));
  return wall.top[0] + k * (wall.top[1] - wall.top[0]);
}

/** A surface's picture: `texel` meters per pixel. Pixels no photo saw are filled with the mean color. */
export interface SurfaceImage extends RgbaImage {
  texel: number;
  /** Share of the pixels some photo saw (0–1). */
  seen: number;
  /** Which pixels some photo saw (1) and which were filled in (0), row by row. */
  mask?: Uint8Array;
}

/** Wall pictures: meters per pixel. */
export const WALL_TEXEL = 0.02;
/** Floor and ceiling pictures: meters per pixel. */
export const FLAT_TEXEL = 0.025;
/** Photos seeing a square more obliquely than this (cosine) are not used for it. */
const MIN_COS = 0.25;
/** Colors kept per square: their middle value wins. */
const VIEWS_PER_TEXEL = 3;

/** The wall's direction along the floor, its length and the normal pointing into the room. */
export function wallFrame(wall: WallRect): { d: [number, number]; length: number; inward: [number, number] } {
  const dx = wall.b[0] - wall.a[0];
  const dz = wall.b[1] - wall.a[1];
  const length = Math.hypot(dx, dz);
  const d: [number, number] = [dx / length, dz / length];
  return { d, length, inward: [-d[1], d[0]] };
}

/** Whether the segments p→q and r→s cross (not counting touching at their ends). */
export function segmentsCross(
  p: readonly [number, number],
  q: readonly [number, number],
  r: readonly [number, number],
  s: readonly [number, number],
): boolean {
  const cross = (o: readonly [number, number], a: readonly [number, number], b: readonly [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const d1 = cross(r, s, p);
  const d2 = cross(r, s, q);
  const d3 = cross(p, q, r);
  const d4 = cross(p, q, s);
  const eps = 1e-9;
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

/** Whether another wall stands between a camera and a point on the floor plan. */
function hidden(from: [number, number], to: [number, number], walls: readonly WallRect[], skip: number): boolean {
  for (let k = 0; k < walls.length; k++) {
    if (k === skip) continue;
    if (segmentsCross(from, to, walls[k].a, walls[k].b)) return true;
  }
  return false;
}

function sample(image: RgbaImage, px: number, py: number, out: number[], at: number) {
  const x = Math.min(image.width - 1.001, Math.max(0, px - 0.5));
  const y = Math.min(image.height - 1.001, Math.max(0, py - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const w = image.width;
  for (let c = 0; c < 3; c++) {
    const i = (y0 * w + x0) * 4 + c;
    const top = image.data[i] * (1 - fx) + image.data[i + 4] * fx;
    const bottom = image.data[i + w * 4] * (1 - fx) + image.data[i + w * 4 + 4] * fx;
    out[at + c] = top * (1 - fy) + bottom * fy;
  }
}

/** Keeps the best few candidates per square and writes the middle color, or marks it unseen. */
class TexelPicker {
  private readonly weights: number[] = [];
  private readonly colors: number[] = [];

  reset() {
    this.weights.length = 0;
    this.colors.length = 0;
  }

  offer(weight: number, image: RgbaImage, px: number, py: number) {
    if (this.weights.length === VIEWS_PER_TEXEL && weight <= Math.min(...this.weights)) return;
    let slot = this.weights.length;
    if (slot === VIEWS_PER_TEXEL) slot = this.weights.indexOf(Math.min(...this.weights));
    this.weights[slot] = weight;
    sample(image, px, py, this.colors, slot * 3);
  }

  /** Writes the color into `out` at `at`; false when no photo offered one. */
  write(out: Uint8ClampedArray, at: number): boolean {
    const n = this.weights.length;
    if (!n) return false;
    for (let c = 0; c < 3; c++) {
      const values = Array.from({ length: n }, (_, k) => this.colors[k * 3 + c]).sort((x, y) => x - y);
      out[at + c] = n === 2 ? (values[0] + values[1]) / 2 : values[n >> 1];
    }
    out[at + 3] = 255;
    return true;
  }
}

/** Fills pixels no photo saw with the mean of the seen ones; returns the seen share. */
function fillUnseen(data: Uint8ClampedArray, seen: Uint8Array): number {
  const mean = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < seen.length; i++) {
    if (!seen[i]) continue;
    for (let c = 0; c < 3; c++) mean[c] += data[i * 4 + c];
    count++;
  }
  const fill = count ? mean.map((m) => m / count) : [200, 200, 200];
  for (let i = 0; i < seen.length; i++) {
    if (seen[i]) continue;
    data.set([fill[0], fill[1], fill[2], 255], i * 4);
  }
  return seen.length ? count / seen.length : 0;
}

/**
 * A wall's picture: `width` pixels along it from `a` to `b`, `height` pixels from the ceiling
 * (top row) down to the floor. `walls` and `index` say which other walls may hide it.
 */
export function wallImage(
  walls: readonly WallRect[],
  index: number,
  views: readonly TextureView[],
  texel = WALL_TEXEL,
): SurfaceImage {
  const wall = walls[index];
  const { d, length, inward } = wallFrame(wall);
  const width = Math.max(1, Math.round(length / texel));
  const height = Math.max(1, Math.round(wall.height / texel));
  const data = new Uint8ClampedArray(width * height * 4);
  const seen = new Uint8Array(width * height);
  // Photos taken from the room's side of the wall.
  const facing = views.filter(
    ({ cam }) => (cam.center[0] - wall.a[0]) * inward[0] + (cam.center[2] - wall.a[1]) * inward[1] > 0.05,
  );
  const picker = new TexelPicker();
  for (let i = 0; i < width; i++) {
    const s = ((i + 0.5) / width) * length;
    const x = wall.a[0] + d[0] * s;
    const z = wall.a[1] + d[1] * s;
    // Slightly into the room, so the wall's own ends do not count as hiding it.
    const foot: [number, number] = [x + inward[0] * 0.01, z + inward[1] * 0.01];
    const usable = facing.filter(({ cam }) => !hidden([cam.center[0], cam.center[2]], foot, walls, index));
    // Above a sloping wall's top is the ceiling, not the wall: left unseen.
    const top = wallTopAt(wall, s);
    for (let j = 0; j < height; j++) {
      const y = wall.height * (1 - (j + 0.5) / height);
      if (y > top) continue;
      picker.reset();
      for (const view of usable) {
        const c = view.cam.center;
        const v: Vec3 = [c[0] - x, c[1] - y, c[2] - z];
        const dist = Math.hypot(v[0], v[1], v[2]);
        const cos = (v[0] * inward[0] + v[2] * inward[1]) / dist;
        if (cos < MIN_COS) continue;
        const pr = project(view.cam, x, y, z);
        if (!pr || pr.px < 0 || pr.py < 0 || pr.px > view.cam.width || pr.py > view.cam.height) continue;
        const kx = view.image.width / view.cam.width;
        const ky = view.image.height / view.cam.height;
        picker.offer(cos / dist, view.image, pr.px * kx, pr.py * ky);
      }
      if (picker.write(data, (j * width + i) * 4)) seen[j * width + i] = 1;
    }
  }
  return { width, height, data, texel, seen: fillUnseen(data, seen), mask: seen };
}

/** Whether a point lies inside a polygon (x z). */
export function insidePolygon(x: number, z: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let k = 0, m = poly.length - 1; k < poly.length; m = k++) {
    const [xk, zk] = poly[k];
    const [xm, zm] = poly[m];
    if (zk > z !== zm > z && x < ((xm - xk) * (z - zk)) / (zm - zk) + xk) inside = !inside;
  }
  return inside;
}

/**
 * The floor's (y = 0) or the ceiling's picture over the outline's bounding box, or over `area`
 * (x0, z0 to x1, z1) when given, for a finer look at part of it: pixel (i, j) is at
 * x = x0 + (i + 0.5) · texel, z = z0 + (j + 0.5) · texel. Points outside the outline stay unseen.
 * `y` is the surface's height, or for a sloping ceiling its height at each point (x, z).
 */
export function flatImage(
  outline: readonly [number, number][],
  walls: readonly WallRect[],
  y: number | ((x: number, z: number) => number),
  views: readonly TextureView[],
  texel = FLAT_TEXEL,
  area?: { x0: number; z0: number; x1: number; z1: number },
): SurfaceImage & { x0: number; z0: number } {
  const xs = outline.map((p) => p[0]);
  const zs = outline.map((p) => p[1]);
  const x0 = area?.x0 ?? Math.min(...xs);
  const z0 = area?.z0 ?? Math.min(...zs);
  const width = Math.max(1, Math.round(((area?.x1 ?? Math.max(...xs)) - x0) / texel));
  const height = Math.max(1, Math.round(((area?.z1 ?? Math.max(...zs)) - z0) / texel));
  const data = new Uint8ClampedArray(width * height * 4);
  const seen = new Uint8Array(width * height);
  const yAt = typeof y === 'number' ? () => y : y;
  // Only the floor is seen from above; a sloping surface is always a ceiling.
  const up = typeof y === 'number' && y <= 0;
  const picker = new TexelPicker();
  for (let j = 0; j < height; j++) {
    const z = z0 + (j + 0.5) * texel;
    for (let i = 0; i < width; i++) {
      const x = x0 + (i + 0.5) * texel;
      if (!insidePolygon(x, z, outline)) continue;
      const y = yAt(x, z);
      picker.reset();
      for (const view of views) {
        const c = view.cam.center;
        const dy = up ? c[1] - y : y - c[1];
        if (dy <= 0.05) continue;
        const dist = Math.hypot(c[0] - x, dy, c[2] - z);
        const cos = dy / dist;
        if (cos < MIN_COS) continue;
        if (hidden([c[0], c[2]], [x, z], walls, -1)) continue;
        const pr = project(view.cam, x, y, z);
        if (!pr || pr.px < 0 || pr.py < 0 || pr.px > view.cam.width || pr.py > view.cam.height) continue;
        picker.offer(
          cos / dist,
          view.image,
          (pr.px * view.image.width) / view.cam.width,
          (pr.py * view.image.height) / view.cam.height,
        );
      }
      if (picker.write(data, (j * width + i) * 4)) seen[j * width + i] = 1;
    }
  }
  return { width, height, data, texel, seen: fillUnseen(data, seen), mask: seen, x0, z0 };
}

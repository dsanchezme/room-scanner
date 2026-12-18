import type { Camera, Vec3 } from './hull';
import { photoCamera, type PhotoCamera } from './photo-camera';

/**
 * Photos placed by the phone's AR tracking (ARCore through WebXR). Each photo keeps the camera's
 * pose and lens as WebXR gives them, and this turns them into what the rest of the app uses: the
 * hull's cameras (`hull.ts`), where the phone is round the object in the orbit's terms, and where
 * a point shows in a photo. Pure.
 *
 * WebXR conventions: matrices are 4 × 4, column-major. The view's `transform.matrix` takes camera
 * coordinates to the session's space (meters, Y up along gravity); the camera looks along −Z with
 * +X right and +Y up. The projection matrix maps camera coordinates to clip space.
 */

export type Mat4 = readonly number[];

/** Where one photo was taken from: the camera's pose and lens, as WebXR gave them. */
export interface ArPlace {
  /** Camera to session space (the view's `transform.matrix`). */
  view: Mat4;
  /** The view's `projectionMatrix`. */
  projection: Mat4;
}

/** What the capture knows about the object in session space. */
export interface ArTarget {
  /** A point on the object (where the user's tap met it), meters. */
  point: Vec3;
  /** Height of the surface it stands on (meters), or null when it could not be found. */
  floorY: number | null;
  /** How wide it looked from the tap, meters [ESTIMATED]: for guiding the distance. */
  width?: number;
}

export const cameraCenter = (place: ArPlace): Vec3 => [place.view[12], place.view[13], place.view[14]];

const unit = (v: Vec3): Vec3 => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

/** The hull's camera for a photo `width × height` pixels. */
export function arCamera(place: ArPlace, width: number, height: number): Camera {
  const { view: m, projection: p } = place;
  return {
    center: cameraCenter(place),
    right: unit([m[0], m[1], m[2]]),
    up: unit([m[4], m[5], m[6]]),
    forward: unit([-m[8], -m[9], -m[10]]),
    // x_ndc = p0 · x/(−z) − p8, so a pixel is w/2 · (1 + x_ndc); the same for y, which points down in pixels.
    focal: ((p[0] * width) / 2 + (p[5] * height) / 2) / 2,
    cx: (width / 2) * (1 - p[8]),
    cy: (height / 2) * (1 + p[9]),
    width,
    height,
  };
}

/**
 * The archive's camera for a photo `width × height` pixels (`photo-camera.ts`): the full pose and
 * the lens from the projection matrix, with each axis's own focal length.
 */
export function arPhotoCamera(place: ArPlace, width: number, height: number): PhotoCamera {
  const p = place.projection;
  return photoCamera('ar', arCamera(place, width, height), { fx: (p[0] * width) / 2, fy: (p[5] * height) / 2 });
}

/** Where a point of session space shows in the photo, as shares of its width and height; null behind the camera. */
export function projectPoint(place: ArPlace, point: Vec3): { x: number; y: number } | null {
  const { view: m, projection: p } = place;
  const d: Vec3 = [point[0] - m[12], point[1] - m[13], point[2] - m[14]];
  // Camera coordinates: the rotation's transpose applied to d.
  const x = d[0] * m[0] + d[1] * m[1] + d[2] * m[2];
  const y = d[0] * m[4] + d[1] * m[5] + d[2] * m[6];
  const z = d[0] * m[8] + d[1] * m[9] + d[2] * m[10];
  if (z >= -1e-6) return null;
  const xn = (p[0] * x) / -z - p[8];
  const yn = (p[5] * y) / -z - p[9];
  return { x: (1 + xn) / 2, y: (1 - yn) / 2 };
}

/**
 * The direction, in camera coordinates, of the ray through a point of the photo (shares of its
 * width and height): what a WebXR hit test is given to find what is under a tap.
 */
export function rayDirection(projection: Mat4, x: number, y: number): Vec3 {
  const xn = 2 * x - 1;
  const yn = 1 - 2 * y;
  return unit([(xn + projection[8]) / projection[0], (yn + projection[9]) / projection[5], -1]);
}

/**
 * Where the camera is round the object, in the orbit capture's terms (`orbit.ts`): the heading it
 * looks along towards the object (clockwise, as a compass heading from the session's −Z) and its
 * height as a pitch (negative: looking down). Same convention as the scan mat's `viewAngles`.
 */
export function anglesRound(center: Vec3, target: Vec3): { headingDeg: number; pitchDeg: number; distance: number } {
  const x = center[0] - target[0];
  const y = center[1] - target[1];
  const z = center[2] - target[2];
  const ground = Math.hypot(x, z);
  return {
    headingDeg: ((((Math.atan2(-x, z) * 180) / Math.PI) % 360) + 360) % 360,
    pitchDeg: -(Math.atan2(y, ground) * 180) / Math.PI,
    distance: Math.hypot(x, y, z),
  };
}

/** How fast the camera turns between two places `seconds` apart, degrees per second. */
export function turnRate(a: ArPlace, b: ArPlace, seconds: number): number {
  // Angle between the two rotations: trace of Ra^T Rb = 1 + 2 cos θ.
  let trace = 0;
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) trace += a.view[c * 4 + r] * b.view[c * 4 + r];
  const angle = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
  return (angle * 180) / Math.PI / Math.max(seconds, 1e-3);
}

/** A ray in session space: where it starts and its unit direction. */
export interface ArRay {
  origin: Vec3;
  direction: Vec3;
}

/** The ray from the camera through a point of the photo (shares of its width and height), in session space. */
export function worldRay(place: ArPlace, x: number, y: number): ArRay {
  const m = place.view;
  const d = rayDirection(place.projection, x, y);
  return {
    origin: cameraCenter(place),
    direction: unit([
      m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
      m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
      m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
    ]),
  };
}

/**
 * A point inside the object from one tap: the ray through the middle of its outline (`through`)
 * and where the surface under it was hit just in front of its base (`floor`). The point of the
 * ray nearest the vertical line through that floor point is on the object's front, at its middle
 * height; it is kept above the floor. When the ray is (nearly) vertical, the floor point is
 * lifted to the ray's nearest height instead.
 */
export function objectPoint(through: ArRay, floor: Vec3): Vec3 {
  const { origin: o, direction: d } = through;
  const flat = d[0] * d[0] + d[2] * d[2];
  if (flat < 1e-6) return [floor[0], floor[1], floor[2]];
  const t = Math.max(0, ((floor[0] - o[0]) * d[0] + (floor[2] - o[2]) * d[2]) / flat);
  return [o[0] + t * d[0], Math.max(floor[1], o[1] + t * d[1]), o[2] + t * d[2]];
}

/**
 * Where to look for the surface the object stands on: just below the bottom middle of its box in
 * the photo (shares), which, seen from above, is the table right in front of its base.
 */
export function belowBox(box: { x: number; y: number; w: number; h: number }): { x: number; y: number } {
  return { x: box.x + box.w / 2, y: Math.min(0.999, box.y + box.h + 0.02) };
}

/**
 * Where the object is in the picture, for the capture's guidance: `lost` when its point is behind
 * the camera or outside the picture, and how far from the middle it is (0 middle, 1 edge), as
 * `offCenter` in `selection.ts`.
 */
export function targetInView(place: ArPlace, point: Vec3): { lost: boolean; offCenter: number } {
  const p = projectPoint(place, point);
  if (!p || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return { lost: true, offCenter: 1 };
  return { lost: false, offCenter: Math.max(Math.abs(p.x - 0.5), Math.abs(p.y - 0.5)) * 2 };
}

/** Turns pixels read from WebGL (bottom row first) into an image's order (top row first), in place. */
export function flipRows<T extends Uint8Array | Uint8ClampedArray>(pixels: T, width: number, height: number): T {
  const row = width * 4;
  const swap = new Uint8Array(row);
  for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
    const a = top * row;
    const b = bottom * row;
    swap.set(pixels.subarray(a, a + row));
    pixels.copyWithin(a, b, b + row);
    pixels.set(swap, b);
  }
  return pixels;
}

/**
 * The middle of the object from the tap, a first guess until photos from round it say better
 * (`RayMeet`): from the point `objectPoint` found at its front, pushed back along the tap's
 * horizontal direction by a third of the object's width as seen (`widthShare` of the picture
 * across) and lowered half way to the surface under it.
 */
export function middleGuess(place: ArPlace, front: Vec3, widthShare: number, floorY: number | null): Vec3 {
  const c = cameraCenter(place);
  const away: Vec3 = [front[0] - c[0], 0, front[2] - c[2]];
  const flat = Math.hypot(away[0], away[2]);
  const width = widthAt(place, front, widthShare);
  const inset = flat > 1e-6 ? Math.min(0.3, width / 3) / flat : 0;
  const y = floorY != null && front[1] > floorY ? (front[1] + floorY) / 2 : front[1];
  return [front[0] + away[0] * inset, y, front[2] + away[2] * inset];
}

/** How wide something `widthShare` of the picture across is, in meters, at `point` (a camera picture spans 2/p0 of the distance). */
export function widthAt(place: ArPlace, point: Vec3, widthShare: number): number {
  const c = cameraCenter(place);
  const distance = Math.hypot(point[0] - c[0], point[1] - c[1], point[2] - c[2]);
  return (widthShare * 2 * distance) / place.projection[0];
}

/** The share of the picture's width an object `width` meters wide at `point` spans, seen from `place`. */
export function fillShare(place: ArPlace, point: Vec3, width: number): number {
  const c = cameraCenter(place);
  const distance = Math.hypot(point[0] - c[0], point[1] - c[1], point[2] - c[2]);
  return distance > 1e-6 ? (width * place.projection[0]) / (2 * distance) : 1;
}

/**
 * Points to show the outline model in a photo, in session space: the object's middle and, when
 * the surface under it is known, a point half way down, so a plain object's lit top and shaded
 * sides are each outlined (`selectParts` in `selection.ts`).
 */
export function promptPoints(middle: Vec3, floorY: number | null): Vec3[] {
  if (floorY == null || middle[1] <= floorY) return [middle];
  return [middle, [middle[0], (middle[1] + floorY) / 2, middle[2]]];
}

/**
 * Where rays through the middle of the object's outline in each photo meet (least squares): its
 * middle, once photos from a few sides are in. Null until three rays that cross well are added.
 */
export class RayMeet {
  private readonly a = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  private readonly b = [0, 0, 0];
  private count = 0;

  add({ origin, direction: d }: ArRay) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const m = (r === c ? 1 : 0) - d[r] * d[c];
        this.a[r * 3 + c] += m;
        this.b[r] += m * origin[c];
      }
    }
    this.count++;
  }

  point(): Vec3 | null {
    if (this.count < 3) return null;
    const a = this.a;
    const det3 = (m: number[]) =>
      m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    const det = det3(a);
    // Rays that are nearly parallel do not fix the point along them [ESTIMATED: relative to n³].
    if (Math.abs(det) < 1e-3 * this.count ** 3) return null;
    const solve = (col: number) => {
      const m = [...a];
      for (let r = 0; r < 3; r++) m[r * 3 + col] = this.b[r];
      return det3(m) / det;
    };
    return [solve(0), solve(1), solve(2)];
  }
}

/**
 * Whether an outline found in a photo can be the object: its box's middle near where the object's
 * middle shows, and its width not far from the object's width as seen from there. The outline
 * model sometimes takes a square of a patterned table, or the table itself, for a small object;
 * such an outline would cut the shape (every outline must hold the object) and pull the middle
 * found from the outlines (`RayMeet`) away. Shares of the photo `frame`; `width` in meters, or
 * null when unknown (then only the place is checked) [ESTIMATED tolerances].
 */
export function plausibleOutline(
  place: ArPlace,
  middle: Vec3,
  width: number | null,
  box: { x: number; y: number; w: number; h: number },
  frame: { width: number; height: number },
): boolean {
  const at = projectPoint(place, middle);
  if (!at) return false;
  const fill = width != null ? fillShare(place, middle, width) : null;
  // Distances in shares of the photo's width, across and down.
  const reach = 0.5 * (fill ?? 0.3) + 0.03;
  const dx = Math.abs(box.x + box.w / 2 - at.x);
  const dy = (Math.abs(box.y + box.h / 2 - at.y) * frame.height) / frame.width;
  if (dx > reach || dy > reach) return false;
  return fill == null || (box.w >= 0.45 * fill && box.w <= 2.2 * fill);
}

/** Where an object `width` meters wide round `middle` should show in a photo (shares), as a square in pixels; null behind the camera. */
export function expectedBox(
  place: ArPlace,
  middle: Vec3,
  width: number,
  frame: { width: number; height: number },
): { x: number; y: number; w: number; h: number } | null {
  const at = projectPoint(place, middle);
  if (!at) return null;
  const w = fillShare(place, middle, width);
  const h = (w * frame.width) / frame.height;
  return { x: at.x - w / 2, y: at.y - h / 2, w, h };
}

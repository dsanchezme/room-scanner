import { detectFeatures, matchFeatures, type Feature, type GreyImage } from './features';
import {
  calibrate,
  carve,
  DEFAULT_FOV_DEG,
  downsample,
  evaluate,
  gridHalfSize,
  keptVoxels,
  makeCamera,
  maskCentroid,
  project,
  resizeCamera,
  voxelSize,
  type Camera,
  type HullView,
  type Mask,
} from './hull';
import {
  modelFromViews,
  MIN_VIEWS,
  PhoneProcessError,
  type PhoneCapture,
  type PhoneModel,
  type PhoneStep,
  type RgbaImage,
} from './phone-object';
import { maskUsable } from './segment';
import { alignTurn, apply, spinAngle, verticalIn, type Lens, type Rot, type TurnView } from './turntable';

/**
 * Processing on the phone an object turned in the hand (`hand.ts`). Pure.
 *
 * A still camera and an object turning about an axis are, seen from the object, an object
 * standing still and a camera walking round it: the orbit capture, which the phone already
 * processes from outlines (`hull.ts`). What the sensors gave there (how far round each photo
 * was) comes here from the photos themselves:
 *
 *   1. Details are matched between consecutive photos of a turn (`features.ts`) and the turn
 *      between them is measured about the vertical (`spinAngle`). The angles are added up, and
 *      when the last photos see the first ones again the sum is scaled to a full 360°.
 *   2. Each turn becomes a ring of an orbit capture, and its outlines refine every angle, the
 *      field of view and the distance (`calibrate`), as for an orbit capture.
 *   3. The second and third turns (on its side, upside down) are lined up with the first one by
 *      making their outlines agree with the first turn's shape (`alignTurn`).
 *
 * The object is taken to turn about the vertical while upright, which is how people turn
 * something in their hand; tilting it a little is absorbed by the outlines.
 */

export interface HandShot {
  /** Turn of the capture (`spot`): 0 upright, 1 on its side, 2 upside down. */
  turn: number;
  /** Phone pitch when the photo was taken (negative: looking down), if the sensors gave it. */
  pitchDeg: number | null;
  /** The object's outline, at the size the hull works with. */
  mask: Mask;
  /** The photo, for colors. */
  image: RgbaImage;
  /** The photo in grey and its outline at the same size, for matching details. */
  grey: GreyImage;
  greyMask: Mask;
}

/** Details may move this share of the photo's longer side between two matched photos. */
const MAX_SHIFT = 0.3;
/** Photos at each end of a turn compared across its start, to close the circle. */
const CLOSING = 3;
/** A closed turn adds up to this (single turns come out short or long: see `predict`); it is scaled to 360°. */
const CLOSED_RANGE: readonly [number, number] = [150, 600];
/** Pitch assumed when the sensors gave none: a phone propped up, looking slightly down. */
const DEFAULT_PITCH = -10;
/** Fewest photos of a later turn worth lining up with the first. */
const MIN_LATER_VIEWS = 6;
/** Photos of a later turn used to line it up with the first. */
const ALIGN_VIEWS = 8;
/** Side of the masks used to calibrate and line up turns. */
const SMALL_SIDE = 100;
/** Voxels per side of the first turn's shape used to line up the others. */
const ALIGN_GRID = 40;

export const lensFor = (width: number, height: number, fovDeg = DEFAULT_FOV_DEG): Lens => ({
  focal: Math.max(width, height) / 2 / Math.tan((fovDeg * Math.PI) / 360),
  cx: width / 2,
  cy: height / 2,
});

/** The object's center and size in a photo, from its outline; null for an empty outline. */
export function turnView(mask: Mask, lens: Lens): TurnView | null {
  const c = maskCentroid(mask);
  if (!c) return null;
  let widest = 0;
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (mask.data[y * mask.width + x]) widest = Math.max(widest, Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y));
    }
  }
  return { center: { x: c.x, y: c.y }, radius: Math.sin(Math.atan(widest / lens.focal)) };
}

/** A camera with the whole scene turned by `u`. */
export function turnCamera(cam: Camera, u: Rot): Camera {
  return {
    ...cam,
    center: apply(u, cam.center),
    right: apply(u, cam.right),
    up: apply(u, cam.up),
    forward: apply(u, cam.forward),
  };
}

/** Intersection over union of a shape drawn into a view and the view's outline. */
export function overlapWith(mask: Mask, cam: Camera, voxels: Float32Array, step: number): number {
  const { width: w, height: h } = mask;
  const drawn = new Uint8Array(w * h);
  for (let p = 0; p < voxels.length; p += 3) {
    const hit = project(cam, voxels[p], voxels[p + 1], voxels[p + 2]);
    if (!hit) continue;
    const r = Math.max(0.5, (cam.focal * step * 0.5) / hit.depth);
    const x0 = Math.max(0, Math.round(hit.px - r));
    const x1 = Math.min(w, Math.round(hit.px + r));
    const y0 = Math.max(0, Math.round(hit.py - r));
    const y1 = Math.min(h, Math.round(hit.py + r));
    for (let y = y0; y < y1; y++) if (x1 > x0) drawn.fill(1, y * w + x0, y * w + x1);
  }
  let both = 0;
  let either = 0;
  for (let i = 0; i < drawn.length; i++) {
    if (drawn[i] && mask.data[i]) both++;
    if (drawn[i] || mask.data[i]) either++;
  }
  return either ? both / either : 0;
}

/**
 * The angle (degrees, cumulative from the first photo) of each photo of one turn, from matched
 * details between consecutive photos; null for photos that could not be linked to the chain.
 * Scaled so a turn that comes back to its start adds up to 360°.
 */
export function spinChain(
  lens: Lens,
  views: readonly (TurnView | null)[],
  features: readonly Feature[][],
  pitchDeg: number,
  maxShift: number,
): (number | null)[] {
  const axis = verticalIn(pitchDeg);
  const angles: (number | null)[] = views.map(() => null);
  const spin = (i: number, j: number) =>
    views[i] && views[j]
      ? spinAngle(lens, views[i]!, views[j]!, matchFeatures(features[i], features[j], maxShift), axis)
      : null;
  const start = views.findIndex((v) => v);
  if (start < 0) return angles;
  angles[start] = 0;
  const steps: number[] = [];
  for (let k = start + 1; k < views.length; k++) {
    if (!views[k]) continue;
    // From the last photo placed, or the one before it when that link is weak.
    const placed = angles.map((a, i) => (a != null && i < k ? i : -1)).filter((i) => i >= 0);
    for (const from of placed.slice(-2).reverse()) {
      const s = spin(from, k);
      if (s) {
        angles[k] = angles[from]! + s.deg;
        if (from === placed[placed.length - 1]) steps.push(s.deg);
        break;
      }
    }
    // No link: assume the object kept turning as before; the outlines correct it later.
    if (angles[k] == null && steps.length) angles[k] = angles[placed[placed.length - 1]]! + median(steps)!;
  }
  const placed = angles.map((a, i) => (a != null ? i : -1)).filter((i) => i >= 0);
  // Closing the circle: the last photos see the first ones again.
  const closings: number[] = [];
  for (const end of placed.slice(-CLOSING)) {
    for (const start of placed.slice(0, CLOSING)) {
      if (end - start < 2 * CLOSING) continue;
      const s = spin(end, start);
      if (s) closings.push(angles[end]! - angles[start]! + s.deg);
    }
  }
  if (closings.length) {
    const total = closings.sort((a, b) => a - b)[Math.floor(closings.length / 2)];
    const magnitude = Math.abs(total);
    if (magnitude >= CLOSED_RANGE[0] && magnitude <= CLOSED_RANGE[1]) {
      const k = 360 / magnitude;
      return angles.map((a) => (a == null ? null : a * k));
    }
  }
  return angles;
}

/** The outline moved so its center is the middle of the picture (the hull's cameras aim there). */
export function recenter(mask: Mask): Mask {
  const c = maskCentroid(mask);
  if (!c) return mask;
  const dx = Math.round(mask.width / 2 - c.x);
  const dy = Math.round(mask.height / 2 - c.y);
  const data = new Uint8Array(mask.width * mask.height);
  for (let y = 0; y < mask.height; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= mask.height) continue;
    for (let x = 0; x < mask.width; x++) {
      const sx = x - dx;
      if (sx >= 0 && sx < mask.width) data[y * mask.width + x] = mask.data[sy * mask.width + sx];
    }
  }
  return { width: mask.width, height: mask.height, data };
}

/** The same shift for the photo, so colors stay on the outline. */
export function recenterImage(image: RgbaImage, mask: Mask): RgbaImage {
  const c = maskCentroid(mask);
  if (!c) return image;
  const kx = image.width / mask.width;
  const ky = image.height / mask.height;
  const dx = Math.round((mask.width / 2 - c.x) * kx);
  const dy = Math.round((mask.height / 2 - c.y) * ky);
  const data = new Uint8ClampedArray(image.data.length);
  for (let y = 0; y < image.height; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= image.height) continue;
    const row = image.data.subarray(sy * image.width * 4, (sy + 1) * image.width * 4);
    for (let x = 0; x < image.width; x++) {
      const sx = x - dx;
      if (sx >= 0 && sx < image.width) data.set(row.subarray(sx * 4, sx * 4 + 4), (y * image.width + x) * 4);
    }
  }
  return { width: image.width, height: image.height, data };
}

/** One turn placed as a ring of an orbit capture: its hull views and cameras (small masks). */
interface PlacedTurn {
  fovDeg: number;
  /** Indices into the shots. */
  members: number[];
  views: HullView[];
  cams: Camera[];
}

/**
 * Places the photos of one turn: angles from details, then the outlines refine them. The
 * object's sense of turning is not known in advance (a turn either way gives the same angles
 * with the other sign), so both are tried and the one the outlines agree with better is kept.
 */
function placeTurn(
  knownFovDeg: number | null,
  minViews: number,
  lens: Lens,
  shots: readonly HandShot[],
  members: readonly number[],
  features: Feature[][],
  onStep: (f: number) => void,
): PlacedTurn | null {
  const pitch = median(members.map((i) => shots[i].pitchDeg).filter((p): p is number => p != null)) ?? DEFAULT_PITCH;
  const views = members.map((i) => turnView(shots[i].greyMask, lens));
  const { width, height } = shots[members[0]].grey;
  const angles = spinChain(
    lens,
    views,
    members.map((i) => features[i]),
    pitch,
    MAX_SHIFT * Math.max(width, height),
  );
  onStep(0.4);
  const placed = members.flatMap((i, k) => (angles[k] != null ? [{ i, angle: angles[k]! }] : []));
  if (placed.length < minViews) return null;
  const small = placed.map((p) => recenter(downsample(shots[p.i].mask, SMALL_SIDE)));
  const ring = (sign: number): HullView[] =>
    placed.map((p, k) => ({ headingDeg: sign * p.angle, pitchDeg: pitch, ring: 0, mask: small[k] }));
  const [plus, minus] = [ring(1), ring(-1)];
  const score = (views: HullView[]) =>
    evaluate(views, { fovDeg: DEFAULT_FOV_DEG, ringRadius: [1], ringAimY: [0], headingOffsetDeg: views.map(() => 0) })
      .score;
  const chosen = score(plus) >= score(minus) ? plus : minus;
  onStep(0.5);
  const calibration = calibrate(chosen, (f) => onStep(0.5 + f * 0.5), knownFovDeg);
  const kept = chosen.map((_, k) => k).filter((k) => calibration.kept[k]);
  if (kept.length < minViews) return null;
  return {
    fovDeg: calibration.params.fovDeg,
    members: kept.map((k) => placed[k].i),
    views: kept.map((k) => chosen[k]),
    cams: kept.map((k) => makeCamera(chosen[k], k, calibration.params)),
  };
}

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * Where each photo was taken from, seen from the object: a camera per shot (for its small,
 * recentered outline of `SMALL_SIDE`), or null for photos that could not be placed.
 */
export function placeHandPhotos(
  shots: readonly HandShot[],
  onStep: (fraction: number) => void = () => {},
): (Camera | null)[] {
  if (!shots.length) return [];
  const { width, height } = shots[0].grey;
  const lens = lensFor(width, height);
  const features: Feature[][] = shots.map((s) => detectFeatures(s.grey, s.greyMask));
  onStep(0.1);
  const turns = [...new Set(shots.map((s) => s.turn))].sort((a, b) => a - b);
  // Progress: details 10 %, placing each turn 60 % in all, lining the later turns up 30 %.
  const share = 0.6 / turns.length;
  const membersOf = (t: number) => shots.map((s, i) => (s.turn === t ? i : -1)).filter((i) => i >= 0);
  // The first turn sets the lens; later turns, lined up with it, may have fewer photos.
  const first = placeTurn(null, MIN_VIEWS, lens, shots, membersOf(turns[0]), features, (f) => onStep(0.1 + share * f));
  const placed = [
    first,
    ...turns
      .slice(1)
      .map((t, n) =>
        first
          ? placeTurn(first.fovDeg, MIN_LATER_VIEWS, lens, shots, membersOf(t), features, (f) =>
              onStep(0.1 + share * (n + 1 + f)),
            )
          : null,
      ),
  ];
  const out: (Camera | null)[] = shots.map(() => null);
  if (!first) return out;
  first.members.forEach((i, k) => (out[i] = first.cams[k]));

  // Line each later turn up with the first turn's shape.
  const grid = { n: ALIGN_GRID, half: gridHalfSize(first.views, first.cams) };
  const voxels = keptVoxels(carve(first.views, first.cams, grid), grid);
  const step = voxelSize(grid);
  const later = placed.slice(1);
  for (const [n, turn] of later.entries()) {
    const done = (f: number) => onStep(0.7 + (0.3 * (n + f)) / later.length);
    if (!turn || !voxels.length) {
      done(1);
      continue;
    }
    const every = Math.max(1, Math.floor(turn.members.length / ALIGN_VIEWS));
    const sample = turn.members.map((_, k) => k).filter((k) => k % every === 0);
    const score = (g: Rot) =>
      sample.reduce((sum, k) => sum + overlapWith(turn.views[k].mask, turnCamera(turn.cams[k], g), voxels, step), 0) /
      sample.length;
    const { g } = alignTurn(score, undefined, done);
    turn.members.forEach((i, k) => (out[i] = turnCamera(turn.cams[k], g)));
  }
  onStep(1);
  return out;
}

/** The model of an object turned in the hand, in the same format as every other model. */
export function buildHandModel(
  capture: PhoneCapture,
  shots: readonly HandShot[],
  options: {
    generator: string;
    engineVersion: string;
    now?: Date;
    onProgress?: (step: PhoneStep, fraction: number) => void;
  },
): PhoneModel {
  const report = options.onProgress ?? (() => {});
  const usable = shots.filter((s) => maskUsable(s.mask) && maskUsable(s.greyMask));
  if (usable.length < MIN_VIEWS) throw new PhoneProcessError('objectNotFound');
  report('spin', 0);
  const cams = placeHandPhotos(usable, (f) => report('spin', f));
  const placed = usable.flatMap((s, i) => (cams[i] ? [{ shot: s, cam: cams[i]! }] : []));
  if (placed.length < MIN_VIEWS) throw new PhoneProcessError('notPlaced');
  return modelFromViews(
    capture,
    placed.map(({ shot }) => ({ mask: recenter(shot.mask), image: recenterImage(shot.image, shot.mask) })),
    placed.map(({ shot, cam }) => resizeCamera(cam, shot.mask.width, shot.mask.height)),
    options,
  );
}

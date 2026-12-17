import { meshGlb } from './glb-mesh';
import {
  calibrate,
  carve,
  downsample,
  gridHalfSize,
  makeCamera,
  project,
  resizeCamera,
  voxelSize,
  type Camera,
  type HullView,
  type Mask,
} from './hull';
import { smooth, surfaceNets, vertexNormals } from './mesh';
import { EXTRAS_KEY, MODEL_FORMAT_VERSION, type ModelResult, type WarningCode } from './model-format';
import { dimension, objectScaleSamples, solveScale, type TapeMeasure } from './scale';
import { maskUsable } from './segment';

/**
 * Processing a scanned object on the phone, from the photos' masks and sensor angles to a GLB in
 * the same format as the PC engine's (`model-format.ts`): the object standing on y = 0, its
 * longest side along X, centered on its footprint, in meters when a tape value gives the scale.
 * Pure: `phone-worker.ts` decodes the photos and runs the segmentation model, then calls this.
 *
 * Steps: calibrate the cameras on small masks (`hull.ts`), carve the hull on full masks, turn it
 * into a smooth mesh (`mesh.ts`), color each vertex from the photos that see it best, then set
 * the axes and the scale as the engine does for objects.
 */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PhoneShot {
  headingDeg: number;
  pitchDeg: number;
  /** Orbit ring the photo belongs to (`spot` in the capture). */
  ring: number;
  mask: Mask;
  image: RgbaImage;
}

export type PhoneErrorCode = 'noSensors' | 'objectNotFound' | 'modelLoad' | 'notPlaced';

export class PhoneProcessError extends Error {
  constructor(readonly code: PhoneErrorCode) {
    super(code);
  }
}

/** Steps reported while working; their texts are `phase.<step>` in i18n. */
export type PhoneStep = 'mapper' | 'spin' | 'shape' | 'texture' | 'analyze';

/** Fewer photos with the object found cannot pin down its shape. */
export const MIN_VIEWS = 12;
/** Side of the masks used while calibrating. */
const CALIBRATION_SIDE = 100;
/** Voxels per side of the final hull: about 1 cm on a 70 cm object, within a phone's memory. */
export const FINAL_GRID = 72;
/** Level of the voxel field where the surface goes (share of the photos that agree). */
const SURFACE_LEVEL = 0.9;
/** Below this share of photos used, the model warns that many were left out. */
const MIN_USED_SHARE = 0.6;
/** Colors blend the photos that see a point best, at most this many. */
const BLEND_VIEWS = 3;
const GREY = 160;

const sortedCopy = (values: Float32Array | number[]) => Float64Array.from(values).sort();
function quantile(sorted: Float64Array, q: number): number {
  if (!sorted.length) return 0;
  const at = Math.min(sorted.length - 1, Math.max(0, q * (sorted.length - 1)));
  const lo = Math.floor(at);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

export interface Placement {
  /** Rotation about Y (radians) that lines the longest side up with X. */
  yaw: number;
  /** Footprint center (in the rotated frame) and the height of the object's base. */
  center: [number, number, number];
  long: number;
  short: number;
  height: number;
}

const rotateY = (x: number, z: number, yaw: number): [number, number] => [
  Math.cos(yaw) * x + Math.sin(yaw) * z,
  -Math.sin(yaw) * x + Math.cos(yaw) * z,
];

/**
 * The object's axes and extent from its mesh: the footprint rotation with the smallest box
 * (searched degree by degree), the longest side along X, the base at the lowest point.
 */
export function placeObject(positions: Float32Array): Placement {
  const count = positions.length / 3;
  const step = Math.max(1, Math.floor(count / 4000));
  const spanAt = (yaw: number) => {
    const xs: number[] = [];
    const zs: number[] = [];
    for (let v = 0; v < count; v += step) {
      const [x, z] = rotateY(positions[v * 3], positions[v * 3 + 2], yaw);
      xs.push(x);
      zs.push(z);
    }
    const sx = sortedCopy(xs);
    const sz = sortedCopy(zs);
    return {
      x: [quantile(sx, 0.002), quantile(sx, 0.998)],
      z: [quantile(sz, 0.002), quantile(sz, 0.998)],
    };
  };
  let best = { yaw: 0, area: Infinity };
  for (let deg = 0; deg < 90; deg++) {
    const yaw = (deg * Math.PI) / 180;
    const s = spanAt(yaw);
    const area = (s.x[1] - s.x[0]) * (s.z[1] - s.z[0]);
    if (area < best.area - 1e-12) best = { yaw, area };
  }
  let yaw = best.yaw;
  let s = spanAt(yaw);
  if (s.z[1] - s.z[0] > s.x[1] - s.x[0]) {
    yaw += Math.PI / 2; // make X the long side
    s = spanAt(yaw);
  }
  const ys = new Float64Array(count);
  for (let v = 0; v < count; v++) ys[v] = positions[v * 3 + 1];
  ys.sort();
  const base = quantile(ys, 0.001);
  const top = quantile(ys, 0.999);
  return {
    yaw,
    center: [(s.x[0] + s.x[1]) / 2, base, (s.z[0] + s.z[1]) / 2],
    long: s.x[1] - s.x[0],
    short: s.z[1] - s.z[0],
    height: top - base,
  };
}

/** Moves points (or, with `direction`, normals) into the object's frame, scaled by `k`. */
export function toObjectFrame(values: Float32Array, place: Placement, k: number, direction = false): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 3) {
    const [x, z] = rotateY(values[i], values[i + 2], place.yaw);
    if (direction) {
      out.set([x, values[i + 1], z], i);
    } else {
      out.set([(x - place.center[0]) * k, (values[i + 1] - place.center[1]) * k, (z - place.center[2]) * k], i);
    }
  }
  return out;
}

function sample(image: RgbaImage, px: number, py: number): [number, number, number] {
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(px)));
  const y = Math.min(image.height - 1, Math.max(0, Math.floor(py)));
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

/**
 * A color per vertex from the photos: of the photos that see the vertex (in front of it and not
 * hidden behind another part, checked against a small depth map of the mesh), the ones facing it
 * most squarely, blended. Vertices no photo sees are grey.
 */
export function colorVertices(
  positions: Float32Array,
  normals: Float32Array,
  views: readonly { cam: Camera; image: RgbaImage }[],
  tolerance: number,
): Uint8Array {
  const count = positions.length / 3;
  const depthMaps = views.map(({ cam }) => {
    const small = resizeCamera(cam, Math.ceil(cam.width / 4), Math.ceil(cam.height / 4));
    const depth = new Float32Array(small.width * small.height).fill(Infinity);
    for (let v = 0; v < count; v++) {
      const hit = project(small, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
      if (!hit) continue;
      const x = Math.floor(hit.px);
      const y = Math.floor(hit.py);
      if (x < 0 || y < 0 || x >= small.width || y >= small.height) continue;
      const i = y * small.width + x;
      if (hit.depth < depth[i]) depth[i] = hit.depth;
    }
    return { small, depth };
  });

  const colors = new Uint8Array(count * 3);
  const picks: { weight: number; rgb: [number, number, number] }[] = [];
  for (let v = 0; v < count; v++) {
    const [x, y, z] = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
    const [nx, ny, nz] = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]];
    picks.length = 0;
    views.forEach(({ cam, image }, i) => {
      const dx = cam.center[0] - x;
      const dy = cam.center[1] - y;
      const dz = cam.center[2] - z;
      const facing = (nx * dx + ny * dy + nz * dz) / (Math.hypot(dx, dy, dz) || 1);
      if (facing <= 0.1) return;
      const hit = project(cam, x, y, z);
      if (!hit || hit.px < 0 || hit.py < 0 || hit.px >= cam.width || hit.py >= cam.height) return;
      const { small, depth } = depthMaps[i];
      const sx = Math.min(small.width - 1, Math.floor((hit.px * small.width) / cam.width));
      const sy = Math.min(small.height - 1, Math.floor((hit.py * small.height) / cam.height));
      if (hit.depth > depth[sy * small.width + sx] + tolerance) return;
      picks.push({ weight: facing * facing, rgb: sample(image, hit.px, hit.py) });
    });
    if (!picks.length) {
      colors.set([GREY, GREY, GREY], v * 3);
      continue;
    }
    picks.sort((a, b) => b.weight - a.weight);
    let total = 0;
    const sum = [0, 0, 0];
    for (const pick of picks.slice(0, BLEND_VIEWS)) {
      total += pick.weight;
      for (let c = 0; c < 3; c++) sum[c] += pick.rgb[c] * pick.weight;
    }
    colors.set(
      sum.map((s) => Math.round(s / total)),
      v * 3,
    );
  }
  return colors;
}

export interface PhoneCapture {
  roomId: string;
  roomName: string;
  floor: string;
  measures: readonly TapeMeasure[];
  /** All photos of the capture, including those without sensor angles. */
  photos: number;
}

export interface PhoneModel {
  glb: Uint8Array;
  result: ModelResult;
}

/**
 * Builds the object's model. `generator` names the app version in the GLB; `onProgress` gets
 * the step and its progress (0–1). Throws `PhoneProcessError` when the photos cannot give one.
 */
export function buildObjectModel(
  capture: PhoneCapture,
  shots: readonly PhoneShot[],
  options: {
    generator: string;
    engineVersion: string;
    now?: Date;
    onProgress?: (step: PhoneStep, fraction: number) => void;
  },
): PhoneModel {
  const report = options.onProgress ?? (() => {});
  if (shots.length < MIN_VIEWS) throw new PhoneProcessError('noSensors');
  const usable = shots.filter((s) => maskUsable(s.mask));
  if (usable.length < MIN_VIEWS) throw new PhoneProcessError('objectNotFound');

  // 1. Where each photo was taken from.
  report('mapper', 0);
  const small: HullView[] = usable.map((s) => ({ ...s, mask: downsample(s.mask, CALIBRATION_SIDE) }));
  const calibration = calibrate(small, (f) => report('mapper', f));
  const used = usable.filter((_, i) => calibration.kept[i]);
  if (used.length < MIN_VIEWS) throw new PhoneProcessError('objectNotFound');
  const usedIndex = usable.map((_, i) => i).filter((i) => calibration.kept[i]);
  const params = {
    ...calibration.params,
    headingOffsetDeg: usedIndex.map((i) => calibration.params.headingOffsetDeg[i]),
  };

  const cams = used.map((s, i) => makeCamera(s, i, params));
  return modelFromViews(capture, used, cams, options);
}

/**
 * Steps 2–4, shared by both ways of capturing: the shape carved from the outlines seen by
 * `cams`, its colors from the photos, then axes, scale and the result.
 */
export function modelFromViews(
  capture: PhoneCapture,
  used: readonly { mask: Mask; image: RgbaImage }[],
  cams: readonly Camera[],
  options: {
    generator: string;
    engineVersion: string;
    now?: Date;
    onProgress?: (step: PhoneStep, fraction: number) => void;
  },
): PhoneModel {
  const report = options.onProgress ?? (() => {});
  // 2. The shape.
  report('shape', 0);
  const grid = { n: FINAL_GRID, half: gridHalfSize(used, cams) };
  const field = carve(used, cams, grid);
  report('shape', 0.6);
  const raw = surfaceNets(field, grid, SURFACE_LEVEL);
  if (!raw.indices.length) throw new PhoneProcessError('objectNotFound');
  const positions = smooth(raw);
  const normals = vertexNormals(positions, raw.indices);
  report('shape', 1);

  // 3. Colors from the photos.
  report('texture', 0);
  const colors = colorVertices(
    positions,
    normals,
    used.map((s, i) => ({ cam: resizeCamera(cams[i], s.image.width, s.image.height), image: s.image })),
    voxelSize(grid) * 2,
  );
  report('texture', 1);

  // 4. Axes, scale and the result, as the PC engine does for objects.
  report('analyze', 0);
  const place = placeObject(positions);
  const ext = { long: place.long, short: place.short, height: place.height };
  const scale = solveScale(objectScaleSamples(capture.measures, ext));
  const warnings: WarningCode[] = ['phoneShape'];
  if (used.length < capture.photos * MIN_USED_SHARE) warnings.push('fewRegistered');
  if (scale.factor == null) warnings.push('noScale');
  else if ((scale.spread ?? 0) > 0.1) warnings.push('scaleDisagrees');
  const f = scale.factor;
  const tape = (key: string) => capture.measures.find((m) => m.key === key)?.valueCm ?? null;
  const k = f ?? 1;
  const result: ModelResult = {
    version: MODEL_FORMAT_VERSION,
    app: 'room-scanner',
    roomId: capture.roomId,
    roomName: capture.roomName,
    floor: capture.floor,
    kind: 'object',
    createdAt: (options.now ?? new Date()).toISOString(),
    engine: { version: options.engineVersion, gpu: false },
    scale,
    dimensions: {
      length: dimension(tape('objectLength'), ext.long, f),
      width: dimension(tape('objectWidth'), ext.short, f),
      height: dimension(tape('objectHeight'), ext.height, f),
    },
    outline:
      f != null
        ? [
            [-(ext.long * f) / 2, -(ext.short * f) / 2],
            [(ext.long * f) / 2, -(ext.short * f) / 2],
            [(ext.long * f) / 2, (ext.short * f) / 2],
            [-(ext.long * f) / 2, (ext.short * f) / 2],
          ]
        : [],
    objects: [],
    stats: { photos: capture.photos, registered: used.length, points: positions.length / 3 },
    warnings,
  };
  const glb = meshGlb(
    {
      positions: toObjectFrame(positions, place, k),
      normals: toObjectFrame(normals, place, 1, true),
      colors,
      indices: raw.indices,
    },
    { name: capture.roomName || 'object', generator: options.generator, extras: { [EXTRAS_KEY]: result } },
  );
  report('analyze', 1);
  return { glb, result };
}

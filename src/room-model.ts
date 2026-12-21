import { arCamera, cameraCenter, type ArPlace } from './ar';
import type { Feature } from './features';
import { texturedGlb, type TexturedPart } from './glb-textured';
import type { Camera, Vec3 } from './hull';
import {
  EXTRAS_KEY,
  MODEL_FORMAT_VERSION,
  type ModelBox,
  type ModelOpening,
  type ModelResult,
  type ModelWall,
  type WarningCode,
} from './model-format';
import { PhoneProcessError, type PhoneCapture, type PhoneModel, type RgbaImage } from './phone-object';
import { encodeRgbPng } from './png';
import { directionToModel, findLayout, RoomLayoutError, toModel, type RoomLayout } from './room-layout';
import { flatGeometry, wallGeometry, type PartGeometry } from './room-mesh';
import { findOpenings, wallEvidence, type FoundOpening } from './room-openings';
import { tracedRoom, type SessionTrace } from './room-trace';
import { mergeCloud, triangulateWalk, type RoomCloud } from './room-points';
import { flatImage, insidePolygon, wallImage, type TextureView, type WallRect } from './room-texture';
import { AR_SCALE_KEY, dimension, scaleFromReference, type ScaleSample } from './scale';
import type { SurfaceHit } from './surface';
import { SURE } from './layout-list';

/**
 * Processing a room walked with AR tracking on the phone (`walk` pattern), from the photos and
 * their poses to a GLB in the same format as the PC engine's (`model-format.ts`): walls, floor
 * and ceiling as textured surfaces with the doors and windows cut out, in meters, the floor at
 * y = 0 and the longer side along X. Pure: `phone-worker.ts` decodes the photos and finds their
 * corners, then calls this.
 *
 * Steps: points from the photos (`room-points.ts`) and from AR tracking's hits (`surface.ts`);
 * floor, ceiling and walls (`room-layout.ts`); a straight-on picture of every surface
 * (`room-texture.ts`); doors and windows on each wall (`room-openings.ts`); furniture tops from
 * the level surfaces AR tracking found; then the model (`room-mesh.ts`, `glb-textured.ts`).
 *
 * Every size is ESTIMATED (AR tracking measures in meters); tape values are MEASURED and only
 * check the scale, except a taped height, which also sets the ceiling.
 */

/** One photo of the walk, as the worker hands it over. */
export interface RoomShot {
  place: ArPlace;
  /** The photo, small (a few hundred pixels across): for the textures. */
  image: RgbaImage;
  /** Corners found in it at `featureSize` (`features.ts`). */
  features: readonly Feature[];
  featureSize: { width: number; height: number };
  /** Surfaces AR tracking hit with the photo (`surface.ts`); empty in older captures. */
  surface: readonly SurfaceHit[];
}

export type RoomStep = 'triangulate' | 'walls' | 'texture' | 'openings' | 'analyze';

/** Fewer placed photos cannot cover a room. */
export const MIN_ROOM_PHOTOS = 20;
/** Furniture tops are level surfaces between these heights (meters)… */
const TOP_LOW = 0.25;
const TOP_HIGH = 1.3;
/** …at least this far from the walls, covering at least this much floor (m²). */
const TOP_MARGIN = 0.1;
const TOP_MIN_AREA = 0.12;
const TOP_CELL = 0.05;
/** Outlines with less of their length backed by points than this ask the user to check them. */
const WALL_SUPPORT = 0.6;

const cm = (m: number) => Math.round(m * 100);

/** The walls round an outline (counter-clockwise), each from one corner to the next. */
export function wallsOf(outline: readonly [number, number][], height: number): WallRect[] {
  return outline.map((a, k) => ({
    a: [a[0], a[1]],
    b: [...outline[(k + 1) % outline.length]] as [number, number],
    height,
  }));
}

/** A camera in the model frame. */
function modelCamera(layout: RoomLayout, cam: Camera): Camera {
  return {
    ...cam,
    center: toModel(layout, cam.center),
    right: directionToModel(layout, cam.right),
    up: directionToModel(layout, cam.up),
    forward: directionToModel(layout, cam.forward),
  };
}

/** The cloud's points and their cameras in the model frame. */
function cloudToModel(layout: RoomLayout, cloud: RoomCloud): { points: Float32Array; origins: Float32Array } {
  const points = new Float32Array(cloud.points.length);
  const origins = new Float32Array(cloud.origins.length);
  for (let i = 0; i < cloud.points.length; i += 3) {
    points.set(toModel(layout, [cloud.points[i], cloud.points[i + 1], cloud.points[i + 2]]), i);
    origins.set(toModel(layout, [cloud.origins[i], cloud.origins[i + 1], cloud.origins[i + 2]]), i);
  }
  return { points, origins };
}

/**
 * Furniture as boxes from the level surfaces AR tracking hit above the floor (a table's top, a
 * bed): hits facing up, binned on a 5 cm grid inside the room; each patch big enough is a box from
 * the floor to its median height.
 */
export function furnitureTops(hits: readonly { p: Vec3; n: Vec3 }[], outline: readonly [number, number][]): ModelBox[] {
  const xs = outline.map((p) => p[0]);
  const zs = outline.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const z0 = Math.min(...zs);
  const nx = Math.ceil((Math.max(...xs) - x0) / TOP_CELL);
  const nz = Math.ceil((Math.max(...zs) - z0) / TOP_CELL);
  if (nx <= 0 || nz <= 0) return [];
  const heights: number[][] = Array.from({ length: nx * nz }, () => []);
  const nearWall = (x: number, z: number) =>
    !insidePolygon(x, z, outline) ||
    [
      [TOP_MARGIN, 0],
      [-TOP_MARGIN, 0],
      [0, TOP_MARGIN],
      [0, -TOP_MARGIN],
    ].some(([dx, dz]) => !insidePolygon(x + dx, z + dz, outline));
  for (const { p, n } of hits) {
    if (n[1] < 0.85 || p[1] < TOP_LOW || p[1] > TOP_HIGH || nearWall(p[0], p[2])) continue;
    const i = Math.min(nx - 1, Math.floor((p[0] - x0) / TOP_CELL));
    const j = Math.min(nz - 1, Math.floor((p[2] - z0) / TOP_CELL));
    heights[j * nx + i].push(p[1]);
  }
  // Patches of neighbouring cells at about the same height (within 8 cm).
  const label = new Int32Array(nx * nz).fill(-1);
  const boxes: { box: ModelBox; area: number }[] = [];
  const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
  for (let start = 0; start < nx * nz; start++) {
    if (!heights[start].length || label[start] >= 0) continue;
    const level = median(heights[start]);
    const cells: number[] = [];
    const queue = [start];
    label[start] = start;
    while (queue.length) {
      const c = queue.pop()!;
      cells.push(c);
      const i = c % nx;
      const j = Math.floor(c / nx);
      for (let dj = -2; dj <= 2; dj++) {
        for (let di = -2; di <= 2; di++) {
          const ni = i + di;
          const nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
          const m = nj * nx + ni;
          if (label[m] >= 0 || !heights[m].length || Math.abs(median(heights[m]) - level) > 0.08) continue;
          label[m] = start;
          queue.push(m);
        }
      }
    }
    const is = cells.map((c) => c % nx);
    const js = cells.map((c) => Math.floor(c / nx));
    const [i0, i1, j0, j1] = [Math.min(...is), Math.max(...is) + 1, Math.min(...js), Math.max(...js) + 1];
    const sx = (i1 - i0) * TOP_CELL;
    const sz = (j1 - j0) * TOP_CELL;
    if (sx * sz < TOP_MIN_AREA) continue;
    const height = median(cells.flatMap((c) => heights[c]));
    const round = (v: number) => Math.round(v * 100) / 100;
    boxes.push({
      area: sx * sz,
      box: {
        id: '',
        label: '',
        x: round(x0 + ((i0 + i1) / 2) * TOP_CELL),
        z: round(z0 + ((j0 + j1) / 2) * TOP_CELL),
        sx: round(sx),
        sy: round(height),
        sz: round(sz),
        yawDeg: 0,
        status: 'ESTIMATED',
        source: 'detected',
      },
    });
  }
  return boxes
    .sort((a, b) => b.area - a.area)
    .slice(0, 12)
    .map(({ box }, i) => ({ ...box, id: `obj-${i + 1}` }));
}

/** A surface's picture as a PNG. */
const png = (image: RgbaImage) => encodeRgbPng(image.width, image.height, image.data);

export function buildRoomModel(
  capture: PhoneCapture,
  shots: readonly RoomShot[],
  options: {
    generator: string;
    engineVersion: string;
    now?: Date;
    onProgress?: (step: RoomStep, fraction: number) => void;
    /** The room traced at the start of the walk, if it was: its corners and openings win. */
    trace?: SessionTrace | null;
  },
): PhoneModel {
  const report = options.onProgress ?? (() => {});
  if (shots.length < MIN_ROOM_PHOTOS) throw new PhoneProcessError('noAr');

  // 1. Points: triangulated from the photos, and hit by AR tracking.
  report('triangulate', 0);
  const triangulated = triangulateWalk(
    shots.map((s) => ({ place: s.place, features: s.features, ...s.featureSize })),
    undefined,
    (f) => report('triangulate', f),
  );
  const cloud = mergeCloud(
    triangulated,
    shots.map((s) => ({ from: cameraCenter(s.place), hits: s.surface })),
  );

  // 2. Floor, ceiling, walls.
  report('walls', 0);
  const tape = (key: string) => capture.measures.find((m) => m.key === key)?.valueCm ?? null;
  const tapeHeight = tape('height');
  const tapeHeightM = tapeHeight != null && tapeHeight > 0 ? tapeHeight / 100 : null;
  const cameras = shots.map((s) => cameraCenter(s.place));
  // Corners the user tapped are where the walls are; without them (or if they cannot be a room)
  // the walls are found in the points.
  const traced = options.trace
    ? tracedRoom(
        options.trace,
        cloud,
        cameras.map((c) => c[1]),
        tapeHeightM,
      )
    : null;
  let layout: RoomLayout;
  try {
    layout = traced?.layout ?? findLayout(cloud, cameras, tapeHeightM);
  } catch (error) {
    if (error instanceof RoomLayoutError) throw new PhoneProcessError(error.code);
    throw error;
  }
  const height = layout.ceilingY - layout.floorY;
  const walls = wallsOf(layout.outline, height);
  report('walls', 1);

  // 3. Straight-on pictures of every surface.
  report('texture', 0);
  const views: TextureView[] = shots.map((s) => ({
    cam: modelCamera(layout, arCamera(s.place, s.image.width, s.image.height)),
    image: s.image,
  }));
  const wallImages = walls.map((_, k) => {
    const image = wallImage(walls, k, views);
    report('texture', ((k + 1) / (walls.length + 2)) * 0.9);
    return image;
  });
  const floorImage = flatImage(layout.outline, walls, 0, views);
  const ceilingImage = flatImage(layout.outline, walls, height, views);
  report('texture', 1);

  // 4. Doors and windows.
  report('openings', 0);
  const model = cloudToModel(layout, cloud);
  const found: FoundOpening[][] =
    traced?.openings ??
    walls.map((wall, k) => {
      const list = findOpenings(wall, wallImages[k], wallEvidence(wall, model.points, model.origins));
      report('openings', (k + 1) / walls.length);
      return list;
    });
  report('openings', 1);

  // 5. Furniture, the result and the model.
  report('analyze', 0);
  const hitsInModel = shots.flatMap((s) =>
    s.surface.map((h) => ({ p: toModel(layout, h.p), n: directionToModel(layout, h.n) })),
  );
  const objects = furnitureTops(hitsInModel, layout.outline);
  const modelWalls: ModelWall[] = walls.map((w, k) => ({
    id: `wall-${k + 1}`,
    a: [round3(w.a[0]), round3(w.a[1])],
    b: [round3(w.b[0]), round3(w.b[1])],
    height: round3(height),
    length: { valueCm: cm(Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1])), status: 'ESTIMATED' },
  }));
  const counters = { door: 0, window: 0 };
  const openings: ModelOpening[] = found.flatMap((list, k) =>
    list.map((o) => ({
      id: `${o.kind}-${++counters[o.kind]}`,
      kind: o.kind,
      wallId: modelWalls[k].id,
      offset: o.offset,
      bottom: o.bottom,
      width: { valueCm: cm(o.width), status: 'ESTIMATED' as const },
      height: { valueCm: cm(o.height), status: 'ESTIMATED' as const },
      confidence: o.confidence,
    })),
  );

  const xs = layout.outline.map((p) => p[0]);
  const zs = layout.outline.map((p) => p[1]);
  const long = Math.max(...xs) - Math.min(...xs);
  const short = Math.max(...zs) - Math.min(...zs);
  const samples: ScaleSample[] = [
    { key: 'length', meters: (tape('length') ?? 0) / 100, modelUnits: long },
    { key: 'width', meters: (tape('width') ?? 0) / 100, modelUnits: short },
  ].filter((s) => s.meters > 0);
  const scale = scaleFromReference({ key: AR_SCALE_KEY, factor: 1 }, samples);
  const warnings: WarningCode[] = [];
  // Walls placed from the floor's edge, or barely backed by points, may be off.
  if (layout.wallsFromFloor || layout.wallSupport < WALL_SUPPORT) warnings.push('wallsNotFound');
  if (!layout.ceilingSeen && !layout.heightTaped) warnings.push('ceilingNotSeen');
  if ((scale.spread ?? 0) > 0.1) warnings.push('scaleDisagrees');
  // Openings the user marked are the room's own, even none; only found ones may be unsure.
  const openingsMarked = traced?.openings != null;
  if (!openingsMarked && (!openings.length || openings.some((o) => o.confidence < SURE))) {
    warnings.push('openingsUnsure');
  }
  const result: ModelResult = {
    version: MODEL_FORMAT_VERSION,
    app: 'room-scanner',
    roomId: capture.roomId,
    roomName: capture.roomName,
    floor: capture.floor,
    kind: 'room',
    createdAt: (options.now ?? new Date()).toISOString(),
    engine: { version: options.engineVersion, gpu: false },
    scale,
    dimensions: {
      length: dimension(tape('length'), long, 1),
      width: dimension(tape('width'), short, 1),
      height: layout.heightTaped ? { valueCm: tapeHeight, status: 'MEASURED' } : dimension(null, height, 1),
    },
    outline: layout.outline.map(([x, z]) => [round3(x), round3(z)]),
    objects,
    walls: modelWalls,
    openings,
    stats: { photos: capture.photos, registered: shots.length, points: cloud.points.length / 3 },
    warnings,
  };

  const box = {
    x0: floorImage.x0,
    z0: floorImage.z0,
    sizeX: floorImage.width * floorImage.texel,
    sizeZ: floorImage.height * floorImage.texel,
  };
  const part = (name: string, g: PartGeometry, image: RgbaImage): TexturedPart => ({ name, ...g, png: png(image) });
  const parts: TexturedPart[] = [
    part('floor', flatGeometry(layout.outline, 0, 'up', box), floorImage),
    part('ceiling', flatGeometry(layout.outline, height, 'down', box), ceilingImage),
    ...walls.map((w, k) =>
      part(
        modelWalls[k].id,
        wallGeometry(
          w,
          found[k].map((o) => ({ offset: o.offset, width: o.width, bottom: o.bottom, top: o.bottom + o.height })),
        ),
        wallImages[k],
      ),
    ),
  ];
  const glb = texturedGlb(parts, {
    name: 'room',
    generator: options.generator,
    extras: { [EXTRAS_KEY]: result },
  });
  report('analyze', 1);
  return { glb, result };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

import { arCamera, cameraCenter, type ArPlace } from './ar';
import type { Feature } from './features';
import { topUnder } from './floor-plan';
import { texturedGlb, type TexturedPart } from './glb-textured';
import type { Camera } from './hull';
import {
  EXTRAS_KEY,
  MODEL_FORMAT_VERSION,
  type ModelFinish,
  type ModelColumn,
  type ModelOpening,
  type ModelResult,
  type ModelWall,
  type WarningCode,
} from './model-format';
import { PhoneProcessError, type PhoneCapture, type PhoneModel, type RgbaImage } from './phone-object';
import { encodeRgbPng } from './png';
import { directionToModel, findLayout, fromModel, RoomLayoutError, toModel, type RoomLayout } from './room-layout';
import { kindsFromPhotos, type PhotoDetection } from './photo-kinds';
import {
  flatGeometry,
  heightOver,
  mergeGeometry,
  panelGeometry,
  wallGeometry,
  type PartGeometry,
  type WallHole,
} from './room-mesh';
import { findOpenings, wallEvidence, type FoundOpening } from './room-openings';
import { tracedRoom, type SessionTrace } from './room-trace';
import { findObjects } from './room-objects';
import { mergeCloud, triangulateWalk, type RoomCloud } from './room-points';
import { flatImage, wallImage, wallTopAt, type SurfaceImage, type TextureView, type WallRect } from './room-texture';
import {
  balanced,
  balancedPattern,
  FALLBACK,
  floorPattern,
  hex,
  patternImage,
  placePattern,
  solidImage,
  surfaceColor,
  whiteBalance,
  type FloorPattern,
  type PixelRect,
  type Rgb,
} from './surface-color';
import { AR_SCALE_KEY, dimension, scaleFromReference, type ScaleSample } from './scale';
import type { SurfaceHit } from './surface';
import { SURE } from './layout-list';

/**
 * Processing a room walked with AR tracking on the phone (`walk` pattern), from the photos and
 * their poses to a GLB in the same format as the PC engine's (`model-format.ts`): walls, floor
 * and ceiling in solid colors (`surface-color.ts`), the floor drawn as tiles or planks when it has them,
 * with the doors and windows cut out and filled with a door's leaf or glass, in meters, the floor at
 * y = 0 and the longer side along X. Pure: `phone-worker.ts` decodes the photos and finds their
 * corners, then calls this.
 *
 * Steps: points from the photos (`room-points.ts`) and from AR tracking's hits (`surface.ts`);
 * floor, ceiling and walls (`room-layout.ts`); a straight-on picture of every surface
 * (`room-texture.ts`); doors and windows on each wall (`room-openings.ts`); furniture and other
 * objects from the level surfaces AR tracking hit and the points between floor and ceiling
 * (`room-objects.ts`); each part's color, from its straight-on picture; then the
 * model (`room-mesh.ts`, `glb-textured.ts`). The pictures themselves are not kept: they mix the
 * light of many photos and look worse than a clean color.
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
  /** What the object detector named in the photo (`photo-kinds.ts`); missing when it did not run. */
  detections?: readonly PhotoDetection[];
}

export type RoomStep = 'triangulate' | 'walls' | 'texture' | 'openings' | 'analyze';

/** Fewer placed photos cannot cover a room. */
export const MIN_ROOM_PHOTOS = 20;
/** Outlines with less of their length backed by points than this ask the user to check them. */
const WALL_SUPPORT = 0.6;

const cm = (m: number) => Math.round(m * 100);

/**
 * The walls round an outline (counter-clockwise), each from one corner to the next. Under a
 * sloping ceiling (`cornerHeights`, one per outline point) each wall is as high as the ceiling
 * over its two ends, its `height` the higher of them.
 */
export function wallsOf(
  outline: readonly [number, number][],
  height: number,
  cornerHeights?: readonly number[],
): WallRect[] {
  return outline.map((a, k) => {
    const next = (k + 1) % outline.length;
    const top: [number, number] | null = cornerHeights ? [cornerHeights[k], cornerHeights[next]] : null;
    return {
      a: [a[0], a[1]],
      b: [...outline[next]] as [number, number],
      height: top ? Math.max(...top) : height,
      ...(top ? { top } : {}),
    };
  });
}

/** Twice the signed area of an outline: positive counter-clockwise. */
function turnOf(points: readonly (readonly [number, number])[]): number {
  return points.reduce((sum, p, k) => {
    const q = points[(k + 1) % points.length];
    return sum + p[0] * q[1] - q[0] * p[1];
  }, 0);
}

/**
 * A column's footprint turned the other way to the room's outline (clockwise), so that walking
 * round it the room is on the left as it is along the walls, and its faces look out into the room.
 */
export function columnFootprint(
  corners: readonly (readonly [number, number])[],
  outline: readonly (readonly [number, number])[],
): [number, number][] {
  const footprint = corners.map(([x, z]): [number, number] => [x, z]);
  return Math.sign(turnOf(footprint)) === Math.sign(turnOf(outline) || 1) ? footprint.reverse() : footprint;
}

/** How far a point is from a wall's line on the floor, within its two ends. */
function distanceToWall(p: readonly [number, number], wall: WallRect): number {
  const [dx, dz] = [wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - wall.a[0]) * dx + (p[1] - wall.a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p[0] - wall.a[0] - dx * t, p[1] - wall.a[1] - dz * t);
}

/** The wall nearest a point (its index): a column takes that wall's color, as it is part of it. */
export function nearestWall(p: readonly [number, number], walls: readonly WallRect[]): number {
  let best = 0;
  walls.forEach((w, k) => {
    if (distanceToWall(p, w) < distanceToWall(p, walls[best])) best = k;
  });
  return best;
}

/**
 * Openings cut down to the wall they are in: under a sloping ceiling a door or window ends at
 * the wall's top over it. One with nothing left under the top is dropped.
 */
function underWallTops(found: readonly FoundOpening[][], walls: readonly WallRect[]): FoundOpening[][] {
  return found.map((list, k) =>
    list.flatMap((o) => {
      const ceiling = Math.min(wallTopAt(walls[k], o.offset), wallTopAt(walls[k], o.offset + o.width));
      // A round top keeps its springing line and loses rise (`topUnder`).
      const { top, rise } = topUnder(o.bottom + o.height, o.rise, ceiling);
      if (top - o.bottom < 0.05) return [];
      const cut: FoundOpening = { ...o, height: top - o.bottom };
      delete cut.rise;
      if (rise != null && rise <= cut.height) cut.rise = rise;
      return [cut];
    }),
  );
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
    /** The trace's corners were found in the photos, not tapped: the plan asks to be checked. */
    traceFound?: boolean;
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
  const sloped = layout.cornerHeights;
  const walls = wallsOf(layout.outline, height, sloped);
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
  const ceilingImage = flatImage(layout.outline, walls, sloped ? heightOver(layout.outline, sloped) : height, views);
  // A finer look at the middle of the floor (up to 2 × 2 m), for its tiles or planks.
  const floorDetail = flatImage(layout.outline, walls, 0, views, FLOOR_DETAIL_TEXEL, middleArea(layout.outline));
  report('texture', 1);

  // 4. Doors and windows.
  report('openings', 0);
  const model = cloudToModel(layout, cloud);
  const found: FoundOpening[][] = underWallTops(
    traced?.openings ??
      walls.map((wall, k) => {
        const list = findOpenings(wall, wallImages[k], wallEvidence(wall, model.points, model.origins));
        report('openings', (k + 1) / walls.length);
        return list;
      }),
    walls,
  );
  report('openings', 1);

  // 5. Colors: each surface's own, white-balanced against the ceiling; doors' leaves; glass.
  report('analyze', 0);
  const holes: WallHole[][] = found.map((list) =>
    list.map((o) => ({
      offset: o.offset,
      width: o.width,
      bottom: o.bottom,
      top: o.bottom + o.height,
      ...(o.rise != null ? { rise: o.rise } : {}),
    })),
  );
  // A translucent roof is the sky's light through it: no color of its own, and no white to
  // balance the others against.
  const translucent = !!traced && options.trace?.ceiling === 'translucent';
  const ceilingSeen = translucent ? null : surfaceColor(ceilingImage);
  const gains = whiteBalance(ceilingSeen);
  const colorOf = (seen: Rgb | null, fallback: Rgb) => (seen ? balanced(seen, gains) : fallback);
  const wallColors = walls.map((w, k) =>
    colorOf(
      surfaceColor(wallImages[k], { exclude: holes[k].map((h) => holeRect(w, wallImages[k], h)) }),
      FALLBACK.wall,
    ),
  );
  const ceilingColor = translucent ? FALLBACK.roof : colorOf(ceilingSeen, FALLBACK.ceiling);
  const pattern: FloorPattern = placePattern(
    balancedPattern(
      floorDetail.seen > 0.3
        ? floorPattern(floorDetail)
        : { kind: 'plain', color: surfaceColor(floorImage) ?? FALLBACK.floor },
      gains,
    ),
    floorDetail.x0,
    floorDetail.z0,
  );
  // An arch is open: nothing fills it, so it has no color (`null`).
  const openingColors = found.map((list, k) =>
    list.map((o, j) =>
      o.kind === 'arch'
        ? null
        : o.kind === 'window'
          ? FALLBACK.glass
          : colorOf(
              surfaceColor(wallImages[k], { area: holeRect(walls[k], wallImages[k], holes[k][j]), inset: 0.15 }),
              FALLBACK.door,
            ),
    ),
  );

  // 6. Furniture, the result and the model.
  const hitsInModel = shots.flatMap((s) =>
    s.surface.map((h) => ({ p: toModel(layout, h.p), n: directionToModel(layout, h.n) })),
  );
  const boxes = findObjects({
    tops: hitsInModel,
    points: model.points,
    outline: layout.outline,
    heightM: layout.ceilingY - layout.floorY,
  });
  // What the photos agree each box is; a box they do not agree on keeps the guess from its size.
  const seen = kindsFromPhotos(
    boxes,
    shots.filter((s) => s.detections?.length).map((s) => ({ place: s.place, detections: s.detections! })),
    (p) => fromModel(layout, p),
  );
  const objects = boxes.map((box) => {
    const kind = seen.get(box.id);
    return kind ? { ...box, seen: { kind: kind.kind, photos: kind.photos } } : box;
  });
  const modelWalls: ModelWall[] = walls.map((w, k) => ({
    id: `wall-${k + 1}`,
    a: [round3(w.a[0]), round3(w.a[1])],
    b: [round3(w.b[0]), round3(w.b[1])],
    height: round3(w.height),
    ...(w.top ? { heights: [round3(w.top[0]), round3(w.top[1])] as [number, number] } : {}),
    length: { valueCm: cm(Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1])), status: 'ESTIMATED' },
  }));
  // Columns: their faces as walls round each footprint, from the floor to the ceiling over them.
  const ceilingAt = sloped ? heightOver(layout.outline, sloped) : null;
  const columnFaces = (traced?.columns ?? []).map((corners) => {
    const footprint = columnFootprint(corners, layout.outline);
    return wallsOf(footprint, height, ceilingAt ? footprint.map(([x, z]) => ceilingAt(x, z)) : undefined);
  });
  const modelColumns: ModelColumn[] = columnFaces.map((faces, k) => ({
    id: `column-${k + 1}`,
    corners: faces.map((f) => [round3(f.a[0]), round3(f.a[1])]),
    height: round3(Math.max(...faces.map((f) => f.height))),
    sides: [
      { valueCm: cm(Math.hypot(faces[0].b[0] - faces[0].a[0], faces[0].b[1] - faces[0].a[1])), status: 'ESTIMATED' },
      { valueCm: cm(Math.hypot(faces[1].b[0] - faces[1].a[0], faces[1].b[1] - faces[1].a[1])), status: 'ESTIMATED' },
    ],
  }));
  const columnColors = columnFaces.map((faces) => {
    const middle: [number, number] = [
      faces.reduce((s, f) => s + f.a[0], 0) / faces.length,
      faces.reduce((s, f) => s + f.a[1], 0) / faces.length,
    ];
    return wallColors[nearestWall(middle, walls)];
  });
  const counters = { door: 0, window: 0, arch: 0 };
  const openings: ModelOpening[] = found.flatMap((list, k) =>
    list.map((o) => ({
      id: `${o.kind}-${++counters[o.kind]}`,
      kind: o.kind,
      wallId: modelWalls[k].id,
      offset: o.offset,
      bottom: o.bottom,
      width: { valueCm: cm(o.width), status: 'ESTIMATED' as const },
      height: { valueCm: cm(o.height), status: 'ESTIMATED' as const },
      // A round top's rise is a semicircle's when it was not cut by the ceiling: ESTIMATED, as every size here.
      ...(o.kind === 'arch' && o.rise != null
        ? { top: 'round' as const, rise: { valueCm: cm(o.rise), status: 'ESTIMATED' as const } }
        : {}),
      confidence: o.confidence,
    })),
  );

  // Which wall (k) and which of its openings (j) each opening is: `openings` lists them in that order.
  const placed = found.flatMap((list, k) => list.map((_, j) => ({ k, j })));
  const finishes: ModelFinish[] = [
    ...modelWalls.map((w, k) => ({ part: w.id, color: hex(wallColors[k]) })),
    {
      part: 'floor',
      color: hex(pattern.color),
      ...(pattern.kind === 'tiles'
        ? { pattern: { kind: 'tiles' as const, sizes: [estimated(pattern.sizeX), estimated(pattern.sizeZ)] } }
        : pattern.kind === 'planks'
          ? { pattern: { kind: 'planks' as const, sizes: [estimated(pattern.width)] } }
          : {}),
    },
    { part: 'ceiling', color: hex(ceilingColor), ...(translucent ? { translucent: true as const } : {}) },
    ...modelColumns.map((c, k) => ({ part: c.id, color: hex(columnColors[k]) })),
    ...openings.flatMap((o, i) => {
      const color = openingColors[placed[i].k][placed[i].j];
      return color ? [{ part: o.id, color: hex(color) }] : [];
    }),
  ];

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
  if (traced && options.traceFound) warnings.push('cornersFound');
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
    ...(modelColumns.length ? { columns: modelColumns } : {}),
    finishes,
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
    part('floor', flatGeometry(layout.outline, 0, 'up', box), patternImage(pattern, box)),
    {
      ...part('ceiling', flatGeometry(layout.outline, sloped ?? height, 'down', box), solidImage(ceilingColor)),
      ...(translucent ? { opacity: ROOF_OPACITY } : {}),
    },
    ...walls.map((w, k) => part(modelWalls[k].id, wallGeometry(w, holes[k]), solidImage(wallColors[k]))),
    ...columnFaces.map((faces, k) =>
      part(modelColumns[k].id, mergeGeometry(faces.map((f) => wallGeometry(f, []))), solidImage(columnColors[k])),
    ),
    // A door's leaf and a window's glass; an arch is left open, with no panel.
    ...openings.flatMap((o, i) => {
      const { k, j } = placed[i];
      const color = openingColors[k][j];
      return color ? [part(o.id, panelGeometry(walls[k], holes[k][j]), solidImage(color))] : [];
    }),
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

/** How opaque a translucent roof is drawn: enough to see it is there, and the room through it. */
const ROOF_OPACITY = 0.3;

/** The floor's finer picture for its pattern: meters a pixel. */
const FLOOR_DETAIL_TEXEL = 0.0125;

/** Up to 2 × 2 m round the middle of the outline's box, within the box. */
function middleArea(outline: readonly [number, number][]): { x0: number; z0: number; x1: number; z1: number } {
  const xs = outline.map((p) => p[0]);
  const zs = outline.map((p) => p[1]);
  const [cx, cz] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
  return {
    x0: Math.max(Math.min(...xs), cx - 1),
    z0: Math.max(Math.min(...zs), cz - 1),
    x1: Math.min(Math.max(...xs), cx + 1),
    z1: Math.min(Math.max(...zs), cz + 1),
  };
}

/** Where a hole is in its wall's picture (rows from the ceiling down), in pixels. */
function holeRect(wall: WallRect, image: SurfaceImage, hole: WallHole): PixelRect {
  const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
  const [kx, ky] = [image.width / length, image.height / wall.height];
  return {
    x0: Math.floor(hole.offset * kx),
    x1: Math.ceil((hole.offset + hole.width) * kx),
    y0: Math.floor((wall.height - hole.top) * ky),
    y1: Math.ceil((wall.height - hole.bottom) * ky),
  };
}

/** A size from the photos, centimeters, ESTIMATED. */
const estimated = (meters: number) => ({ valueCm: Math.round(meters * 1000) / 10, status: 'ESTIMATED' as const });

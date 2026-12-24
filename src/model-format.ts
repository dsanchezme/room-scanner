/**
 * The processed model of a space or of a scanned object, as the PC engine produces it and the
 * viewer reads it.
 *
 * Shared by the engine (`engine/`) and the app. It travels inside the GLB file, in the glTF
 * root `extras.roomScanner`, so one file carries the 3D model and everything known about it.
 * Pure: types, validation and small helpers only.
 *
 * Coordinates are meters, Y up, the floor at y = 0, the room's long axis along X and its short
 * axis along Z, centered on the room. An object (`kind: 'object'`) uses the same frame: standing
 * on y = 0, its longest side along X, centered on its footprint; its `outline` is that footprint
 * and `dimensions` are the object's own sizes. Values are never invented: each dimension says whether it
 * was taped (`MEASURED`), derived from the reconstruction (`ESTIMATED`) or is unknown (`PENDING`).
 */

export const MODEL_FORMAT_VERSION = 1;
/** glTF root `extras` key that holds the `ModelResult`. */
export const EXTRAS_KEY = 'roomScanner';

export type ValueStatus = 'MEASURED' | 'ESTIMATED' | 'PENDING';

export interface Dimension {
  valueCm: number | null;
  status: ValueStatus;
}

/** A large object (bed, table, wardrobe…) as an editable box standing on the floor. */
/** What a box in a space is: the user's choice, or a guess from its size (see `object-kinds.ts`). */
export const OBJECT_KINDS = [
  'bed',
  'sofa',
  'table',
  'coffeeTable',
  'chair',
  'wardrobe',
  'cabinet',
  'counter',
  'fridge',
  'other',
] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export interface ModelBox {
  id: string;
  /** Name given by the user; empty for detected boxes, which the UI numbers. */
  label: string;
  /** Center of the footprint on the floor, meters. */
  x: number;
  z: number;
  /** Size along X, Y (height) and Z, meters. */
  sx: number;
  sy: number;
  sz: number;
  /** Rotation around Y, degrees. */
  yawDeg: number;
  /** Detected sizes are estimates; a box the user sized with a tape would be MEASURED. */
  status: ValueStatus;
  source: 'detected' | 'user';
  /** For a scanned object placed in the space: its id in the object library, to draw its model. */
  objectId?: string;
  /** What the user said the box is. Unset, the app takes the photos' kind, else guesses from its size. */
  kind?: ObjectKind;
  /** What the walk's photos agree the box is (`photo-kinds.ts`), and in how many photos. */
  seen?: { kind: ObjectKind; photos: number };
}

/**
 * One wall of a space, as seen from inside: a vertical rectangle standing on the floor from `a`
 * to `b` (meters on the floor, x z). Walking from `a` to `b` the room is on the left, so the
 * walls run counter-clockwise round the outline.
 */
export interface ModelWall {
  id: string;
  a: [number, number];
  b: [number, number];
  /** Height, meters: under a sloping ceiling, its highest point. */
  height: number;
  /** Under a sloping ceiling: its height at `a` and at `b` (meters), its top straight between them. */
  heights?: [number, number];
  length: Dimension;
}

/**
 * A column standing in the room, from the floor to the ceiling: its footprint (four corners on
 * the floor, x z meters, clockwise so its faces look out into the room) and its two sides.
 */
export interface ModelColumn {
  id: string;
  corners: [number, number][];
  /** Height, meters: under a sloping ceiling, the ceiling's over its highest corner. */
  height: number;
  /** Its two sides (first corner to second, second to third), ESTIMATED from the trace. */
  sides: [Dimension, Dimension];
}

/** A door, a window, or an arch: a doorless opening standing on the floor, left open in the model. */
export type OpeningKind = 'door' | 'window' | 'arch';
export const OPENING_KINDS: readonly OpeningKind[] = ['door', 'window', 'arch'];

/**
 * The color of a part of a room's model (phone models: one solid color per part, `surface-color.ts`),
 * and for a floor with a pattern its kind and sizes.
 */
export interface ModelFinish {
  /** The part it colors: a wall's or an opening's id, `floor` or `ceiling`; the GLB material of that name. */
  part: string;
  /** `#rrggbb`. */
  color: string;
  /** Tiles (sizes along x and z) or planks (their width), ESTIMATED from the photos. */
  pattern?: { kind: 'tiles' | 'planks'; sizes: Dimension[] };
  /** The ceiling is a translucent roof: drawn see-through, its color not taken from the photos. */
  translucent?: true;
}

/** A door, a window or an arch in a wall, as a rectangle on it, or for a round-topped arch a rectangle under an arc. */
export interface ModelOpening {
  id: string;
  kind: OpeningKind;
  /** The wall it is in (`ModelWall.id`). */
  wallId: string;
  /** From the wall's `a` end to the opening's near side, meters. */
  offset: number;
  /** Height of its bottom above the floor (0 for a door or an arch), meters. */
  bottom: number;
  width: Dimension;
  /** To its highest point: for a round top, the crown. */
  height: Dimension;
  /** Arches only: `round` for a round top (semicircular or segmental); missing for a flat one. */
  top?: 'round';
  /** A round top: how far the crown rises above where the curve starts on each side. */
  rise?: Dimension;
  /** How sure the detection is (0–1); openings drawn by the user are 1. */
  confidence: number;
}

/** Warnings the viewer explains to the user (texts in i18n: `model.warning.<code>`). */
export const WARNING_CODES = [
  'fewRegistered',
  'noScale',
  'scaleDisagrees',
  'noScaleRule',
  'noObjects',
  'objectNotFound',
  'phoneShape',
  'wallsNotFound',
  'ceilingNotSeen',
  'openingsUnsure',
  'cornersFound',
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];

export interface ModelResult {
  version: number;
  app: 'room-scanner';
  roomId: string;
  roomName: string;
  floor: string;
  kind: string;
  createdAt: string;
  engine: { version: string; gpu: boolean };
  scale: {
    /** ESTIMATED when derived from tape values, PENDING when the model has no real scale. */
    status: ValueStatus;
    /** Meters per reconstruction unit. */
    factor: number | null;
    /** Measure keys used to set the scale. */
    sources: string[];
    /** Largest relative disagreement between the measures used (0.03 = 3 %). */
    spread: number | null;
  };
  dimensions: { length: Dimension; width: Dimension; height: Dimension };
  /** Room outline on the floor, meters, counter-clockwise; empty if unknown. */
  outline: [number, number][];
  objects: ModelBox[];
  /** Walls round the outline, counter-clockwise; empty when not found (models from older engines). */
  walls: ModelWall[];
  /** Doors and windows in those walls. */
  openings: ModelOpening[];
  /** Columns the user marked in the room; absent when none. */
  columns?: ModelColumn[];
  /** Each part's color (phone models); absent from models that keep photo textures. */
  finishes?: ModelFinish[];
  stats: { photos: number; registered: number; points: number };
  warnings: WarningCode[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isStatus = (v: unknown): v is ValueStatus => v === 'MEASURED' || v === 'ESTIMATED' || v === 'PENDING';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function readDimension(v: unknown): Dimension {
  if (!isObject(v) || !isStatus(v.status)) return { valueCm: null, status: 'PENDING' };
  return { valueCm: isNum(v.valueCm) ? v.valueCm : null, status: isNum(v.valueCm) ? v.status : 'PENDING' };
}

function readSeen(v: unknown): { seen: NonNullable<ModelBox['seen']> } | null {
  if (!isObject(v) || !OBJECT_KINDS.includes(v.kind as ObjectKind) || !isNum(v.photos) || v.photos < 1) return null;
  return { seen: { kind: v.kind as ObjectKind, photos: Math.round(v.photos) } };
}

function readBox(v: unknown, index: number): ModelBox | null {
  if (!isObject(v)) return null;
  const nums = ['x', 'z', 'sx', 'sy', 'sz'] as const;
  if (!nums.every((k) => isNum(v[k]))) return null;
  return {
    id: typeof v.id === 'string' && v.id ? v.id : `box-${index + 1}`,
    label: typeof v.label === 'string' ? v.label : '',
    x: v.x as number,
    z: v.z as number,
    sx: Math.abs(v.sx as number),
    sy: Math.abs(v.sy as number),
    sz: Math.abs(v.sz as number),
    yawDeg: isNum(v.yawDeg) ? v.yawDeg : 0,
    status: isStatus(v.status) ? v.status : 'ESTIMATED',
    source: v.source === 'user' ? 'user' : 'detected',
    ...(typeof v.objectId === 'string' && v.objectId ? { objectId: v.objectId } : {}),
    ...(OBJECT_KINDS.includes(v.kind as ObjectKind) ? { kind: v.kind as ObjectKind } : {}),
    ...(readSeen(v.seen) ?? {}),
  };
}

const isPoint = (p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]);

function readWall(v: unknown, index: number): ModelWall | null {
  if (!isObject(v) || !isPoint(v.a) || !isPoint(v.b) || !isNum(v.height) || v.height <= 0) return null;
  return {
    id: typeof v.id === 'string' && v.id ? v.id : `wall-${index + 1}`,
    a: [v.a[0], v.a[1]],
    b: [v.b[0], v.b[1]],
    height: v.height,
    ...(Array.isArray(v.heights) && v.heights.length === 2 && v.heights.every((h) => isNum(h) && h > 0)
      ? { heights: [v.heights[0] as number, v.heights[1] as number] as [number, number] }
      : {}),
    length: readDimension(v.length),
  };
}

function readOpening(v: unknown, index: number, walls: readonly ModelWall[]): ModelOpening | null {
  if (!isObject(v) || !OPENING_KINDS.includes(v.kind as OpeningKind)) return null;
  if (typeof v.wallId !== 'string' || !walls.some((w) => w.id === v.wallId)) return null;
  if (!isNum(v.offset) || !isNum(v.bottom)) return null;
  const kind = v.kind as OpeningKind;
  // A round top only on an arch, and with a known rise; anything else reads as flat.
  const rise = kind === 'arch' && v.top === 'round' ? readDimension(v.rise) : null;
  return {
    id: typeof v.id === 'string' && v.id ? v.id : `opening-${index + 1}`,
    kind,
    wallId: v.wallId,
    offset: v.offset,
    bottom: v.bottom,
    width: readDimension(v.width),
    height: readDimension(v.height),
    ...(rise && rise.valueCm != null && rise.valueCm > 0 ? { top: 'round' as const, rise } : {}),
    confidence: isNum(v.confidence) ? Math.min(1, Math.max(0, v.confidence)) : 0,
  };
}

function readColumn(v: unknown, index: number): ModelColumn | null {
  if (!isObject(v) || !Array.isArray(v.corners) || v.corners.length !== 4 || !v.corners.every(isPoint)) return null;
  if (!isNum(v.height) || v.height <= 0) return null;
  const sides = Array.isArray(v.sides) ? v.sides : [];
  return {
    id: typeof v.id === 'string' && v.id ? v.id : `column-${index + 1}`,
    corners: v.corners.map((p: [number, number]): [number, number] => [p[0], p[1]]),
    height: v.height,
    sides: [readDimension(sides[0]), readDimension(sides[1])],
  };
}

function readFinish(v: unknown): ModelFinish | null {
  if (!isObject(v) || typeof v.part !== 'string' || !v.part) return null;
  if (typeof v.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(v.color)) return null;
  const p = isObject(v.pattern) ? v.pattern : null;
  const pattern =
    p && (p.kind === 'tiles' || p.kind === 'planks') && Array.isArray(p.sizes)
      ? { kind: p.kind as 'tiles' | 'planks', sizes: p.sizes.map(readDimension) }
      : undefined;
  return {
    part: v.part,
    color: v.color.toLowerCase(),
    ...(pattern ? { pattern } : {}),
    ...(v.translucent === true ? { translucent: true as const } : {}),
  };
}

/**
 * Reads a result from untrusted JSON (a GLB from Drive or from disk). Missing or malformed
 * parts become PENDING or empty, never made-up values. Returns null if it is not ours at all.
 */
export function parseModelResult(v: unknown): ModelResult | null {
  if (!isObject(v) || v.app !== 'room-scanner' || typeof v.roomId !== 'string' || !v.roomId) return null;
  const scale = isObject(v.scale) ? v.scale : {};
  const dims = isObject(v.dimensions) ? v.dimensions : {};
  const stats = isObject(v.stats) ? v.stats : {};
  const engine = isObject(v.engine) ? v.engine : {};
  const factor = isNum(scale.factor) && scale.factor > 0 ? scale.factor : null;
  const walls = Array.isArray(v.walls) ? v.walls.map(readWall).filter((w): w is ModelWall => w !== null) : [];
  return {
    version: isNum(v.version) ? v.version : MODEL_FORMAT_VERSION,
    app: 'room-scanner',
    roomId: v.roomId,
    roomName: typeof v.roomName === 'string' ? v.roomName : '',
    floor: typeof v.floor === 'string' ? v.floor : '',
    kind: typeof v.kind === 'string' ? v.kind : 'room',
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
    engine: { version: typeof engine.version === 'string' ? engine.version : '', gpu: engine.gpu === true },
    scale: {
      status: factor != null && isStatus(scale.status) ? scale.status : 'PENDING',
      factor,
      sources: Array.isArray(scale.sources) ? scale.sources.filter((s): s is string => typeof s === 'string') : [],
      spread: isNum(scale.spread) ? scale.spread : null,
    },
    dimensions: {
      length: readDimension(dims.length),
      width: readDimension(dims.width),
      height: readDimension(dims.height),
    },
    outline: Array.isArray(v.outline) ? v.outline.filter(isPoint) : [],
    objects: Array.isArray(v.objects) ? v.objects.map(readBox).filter((b): b is ModelBox => b !== null) : [],
    walls,
    openings: Array.isArray(v.openings)
      ? v.openings.map((o, i) => readOpening(o, i, walls)).filter((o): o is ModelOpening => o !== null)
      : [],
    ...(Array.isArray(v.columns) && v.columns.length
      ? { columns: v.columns.map(readColumn).filter((c): c is ModelColumn => c !== null) }
      : {}),
    ...(Array.isArray(v.finishes)
      ? { finishes: v.finishes.map(readFinish).filter((f): f is ModelFinish => f !== null) }
      : {}),
    stats: {
      photos: isNum(stats.photos) ? stats.photos : 0,
      registered: isNum(stats.registered) ? stats.registered : 0,
      points: isNum(stats.points) ? stats.points : 0,
    },
    warnings: Array.isArray(v.warnings)
      ? v.warnings.filter((w): w is WarningCode => (WARNING_CODES as readonly unknown[]).includes(w))
      : [],
  };
}

/**
 * A result for a model that did not come from our engine (e.g. a GLB from another app):
 * nothing is known about its scale, so every dimension is PENDING.
 */
export function foreignResult(roomId: string, name: string, now = new Date()): ModelResult {
  const pending: Dimension = { valueCm: null, status: 'PENDING' };
  return {
    version: MODEL_FORMAT_VERSION,
    app: 'room-scanner',
    roomId,
    roomName: name,
    floor: '',
    kind: 'imported',
    createdAt: now.toISOString(),
    engine: { version: '', gpu: false },
    scale: { status: 'PENDING', factor: null, sources: [], spread: null },
    dimensions: { length: pending, width: pending, height: pending },
    outline: [],
    objects: [],
    walls: [],
    openings: [],
    stats: { photos: 0, registered: 0, points: 0 },
    warnings: ['noScale'],
  };
}

/**
 * Reads the result stored in a GLB's root `extras`. A GLB from another app has none: it gets
 * a result with everything PENDING, under `fallbackId`.
 */
export function resultFromGlbJson(json: { extras?: Record<string, unknown> }, fallbackId: string, name: string) {
  return parseModelResult(json.extras?.[EXTRAS_KEY]) ?? foreignResult(fallbackId, name);
}

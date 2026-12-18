import type { MeasureKey } from './db';

/**
 * Kinds of space. A kind exists only where it changes how the space is captured, which tape
 * measurements are asked for, or how the PC engine processes it; it is not just a label.
 *
 * | kind    | capture pattern                           | measurements            | processing hints          |
 * | ------- | ----------------------------------------- | ----------------------- | ------------------------- |
 * | room    | photosphere at 4 places                   | length, width, height   | exhaustive matching       |
 * | room    | walk round it with AR (`WALK_PROFILE`)    | none required           | exhaustive, AR poses      |
 * | outdoor | photosphere at 6 places (bigger, open)    | length, width           | exhaustive, mask the sky  |
 * | stairs  | walking path: up, then down               | step rise, run, width   | sequential matching       |
 * | facade  | walking path along the sidewalk, 3 passes | facade width            | sequential, mask the sky  |
 * | object  | orbit: walk around it, 3 rings of heights | longest side (+ others) | exhaustive, crop object   |
 * | object  | on the scan mat (`MAT_PROFILE`): 3 rings  | none required           | exhaustive, mat scale     |
 * | object  | with AR tracking (`AR_PROFILE`): 3 rings  | none required           | exhaustive, AR scale      |
 *
 * An `object` is not a space: it is a single thing (a table, a chair) scanned on its own, kept
 * in the object library rather than in a project (see `objects.ts`). A small object can instead
 * be scanned in the hand (`ObjectMode` 'hand', `HAND_PROFILE`): the phone stays still and the
 * user turns the object in front of it.
 */
export const SPACE_KINDS = ['room', 'outdoor', 'stairs', 'facade'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** Every kind of capture: the kinds of space plus a single object. */
export const CAPTURE_KINDS = [...SPACE_KINDS, 'object'] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];

export type CapturePattern = 'sphere' | 'path' | 'orbit' | 'hand' | 'mat' | 'ar' | 'walk';

/** One walk of a path capture. `facingOffsetDeg` is relative to the heading at the start of the first pass. */
export interface PathPass {
  id: string;
  /** null: free heading (stairs follow the flight). A number: keep facing that direction. */
  facingOffsetDeg: number | null;
  /** Shots after which the pass counts as complete (the user may keep going). */
  minShots: number;
}

/**
 * One ring of the orbit pattern: the user walks all the way around the object holding the phone
 * at one height, aiming at the object. The camera's pitch tells the heights apart (looking down
 * steeply from above, at chest height, or from low down); the compass heading tells how far
 * around the object the user has walked, since the camera always faces it.
 */
export interface OrbitRing {
  id: 'middle' | 'high' | 'low';
  /** Camera pitch at this height, in degrees (negative: looking down). */
  pitchDeg: number;
  /** Allowed deviation from `pitchDeg`. */
  toleranceDeg: number;
  /** Photo positions around the object, evenly spaced by heading. */
  slots: number;
  /** Photos after which the ring counts as complete (the user may fill the rest). */
  minShots: number;
}

/**
 * One turn of the hand pattern: the user holds the object one way up and turns it slowly all the
 * way round in front of the still phone.
 */
export interface HandTurn {
  id: 'upright' | 'side' | 'flipped';
  /** Photos after which the turn counts as complete (the user may keep going). */
  minShots: number;
}

export interface KindProfile {
  pattern: CapturePattern;
  /** Places for the photosphere pattern. */
  recommendedSpots: number;
  /** Walks for the path pattern. */
  passes: readonly PathPass[];
  /** Rings for the orbit pattern. */
  rings: readonly OrbitRing[];
  /** Turns for the hand pattern. */
  turns: readonly HandTurn[];
  measures: readonly { key: MeasureKey; required: boolean }[];
  /** Written to the export so the PC engine can pick its settings. */
  processing: { matcher: 'exhaustive' | 'sequential'; maskSky: boolean };
}

export const KIND_PROFILES: Record<CaptureKind, KindProfile> = {
  room: {
    pattern: 'sphere',
    recommendedSpots: 4,
    passes: [],
    rings: [],
    turns: [],
    measures: [
      { key: 'length', required: true },
      { key: 'width', required: true },
      { key: 'height', required: true },
      { key: 'door', required: false },
      { key: 'diagonal', required: false },
    ],
    processing: { matcher: 'exhaustive', maskSky: false },
  },
  outdoor: {
    pattern: 'sphere',
    recommendedSpots: 6,
    passes: [],
    rings: [],
    turns: [],
    measures: [
      { key: 'length', required: true },
      { key: 'width', required: true },
      { key: 'diagonal', required: false },
    ],
    processing: { matcher: 'exhaustive', maskSky: true },
  },
  stairs: {
    pattern: 'path',
    recommendedSpots: 0,
    passes: [
      { id: 'up', facingOffsetDeg: null, minShots: 15 },
      { id: 'down', facingOffsetDeg: null, minShots: 15 },
    ],
    rings: [],
    turns: [],
    measures: [
      { key: 'stepRise', required: true },
      { key: 'stepRun', required: true },
      { key: 'stairWidth', required: true },
    ],
    processing: { matcher: 'sequential', maskSky: false },
  },
  facade: {
    pattern: 'path',
    recommendedSpots: 0,
    passes: [
      { id: 'straight', facingOffsetDeg: 0, minShots: 10 },
      { id: 'left', facingOffsetDeg: -35, minShots: 8 },
      { id: 'right', facingOffsetDeg: 35, minShots: 8 },
    ],
    rings: [],
    turns: [],
    measures: [
      { key: 'facadeWidth', required: true },
      { key: 'door', required: false },
    ],
    processing: { matcher: 'sequential', maskSky: true },
  },
  object: {
    pattern: 'orbit',
    recommendedSpots: 0,
    passes: [],
    // About 15° between photos at chest height (most of the shape and the texture), 30° from
    // above (the top) and from low down (legs, the underside of a table top): ~48 photos.
    rings: [
      { id: 'middle', pitchDeg: -30, toleranceDeg: 15, slots: 24, minShots: 18 },
      { id: 'high', pitchDeg: -60, toleranceDeg: 15, slots: 12, minShots: 9 },
      { id: 'low', pitchDeg: -5, toleranceDeg: 15, slots: 12, minShots: 9 },
    ],
    // One tape value is enough to scale the model (in a store the longest side is often all the
    // label gives); the others make the sizes MEASURED instead of ESTIMATED.
    measures: [
      { key: 'objectLength', required: true },
      { key: 'objectWidth', required: false },
      { key: 'objectHeight', required: false },
    ],
    processing: { matcher: 'exhaustive', maskSky: false },
    turns: [],
  },
};

/**
 * How a scanned object is captured: walking around it with AR tracking, on the scan mat, walking
 * around it with the compass, or turning it in the hand.
 */
export type ObjectMode = 'orbit' | 'hand' | 'mat' | 'ar';
export const OBJECT_MODES: readonly ObjectMode[] = ['ar', 'mat', 'orbit', 'hand'];

/**
 * A small object turned in the hand in front of a still phone. The sensors cannot say how far
 * the object turned, so photos are taken when the image of the object has changed enough
 * (`hand.ts`), and the engine places them from the object's own texture, with everything but the
 * object masked out (the background stands still, so it would say the camera never moved).
 * About 15° between photos when upright, coarser on its side and upside down: ~44 photos.
 */
export const HAND_PROFILE: KindProfile = {
  ...KIND_PROFILES.object,
  pattern: 'hand',
  rings: [],
  turns: [
    { id: 'upright', minShots: 20 },
    { id: 'side', minShots: 14 },
    { id: 'flipped', minShots: 10 },
  ],
};

/**
 * An object standing on the printed scan mat (`mat.ts`). The markers on the sheet say where
 * every photo was taken from and how big things are, so the object needs no texture and no tape:
 * the rings are those of the orbit, with the camera's height and place read from the mat instead
 * of the compass, which also works when the mat turns on a plate in front of a still phone. Seen
 * too low, the markers flatten and cannot be read, so the low ring is not as low as the orbit's.
 */
export const MAT_PROFILE: KindProfile = {
  ...KIND_PROFILES.object,
  pattern: 'mat',
  rings: [
    { id: 'middle', pitchDeg: -35, toleranceDeg: 10, slots: 24, minShots: 18 },
    { id: 'high', pitchDeg: -60, toleranceDeg: 12, slots: 12, minShots: 9 },
    { id: 'low', pitchDeg: -20, toleranceDeg: 6, slots: 12, minShots: 9 },
  ],
  // The mat gives the scale: tape values only make sizes MEASURED and check the print.
  measures: [
    { key: 'objectLength', required: false },
    { key: 'objectWidth', required: false },
    { key: 'objectHeight', required: false },
  ],
};

/**
 * An object walked round with the phone's AR tracking (ARCore through WebXR, `ar.ts`): it knows
 * where the phone is from the room itself, in meters, so the object needs no texture, no mat and
 * no tape. The rings are the orbit's, with the camera's place round the object read from the
 * tracking instead of the compass.
 */
export const AR_PROFILE: KindProfile = {
  ...MAT_PROFILE,
  pattern: 'ar',
  rings: [
    { id: 'middle', pitchDeg: -35, toleranceDeg: 10, slots: 24, minShots: 18 },
    { id: 'high', pitchDeg: -60, toleranceDeg: 12, slots: 12, minShots: 9 },
    { id: 'low', pitchDeg: -15, toleranceDeg: 8, slots: 12, minShots: 9 },
  ],
};

/**
 * How a room is captured: with the photosphere (the default, any phone) or by walking round it
 * with AR tracking (`ar`), chosen on its own when the room is created on a phone that has AR.
 */
export type RoomMode = 'sphere' | 'ar';

/**
 * A room walked round with the phone's AR tracking (`walk.ts`): photos are taken as the user
 * moves, each placed in meters by the tracking, so the walls get the depth a photosphere cannot
 * give and the model needs no tape for its scale. One pass; tape values only check it.
 */
export const WALK_PROFILE: KindProfile = {
  ...KIND_PROFILES.room,
  pattern: 'walk',
  recommendedSpots: 0,
  passes: [{ id: 'room', facingOffsetDeg: null, minShots: 60 }],
  measures: KIND_PROFILES.room.measures.map((m) => ({ ...m, required: false })),
};

/** The capture plan of a space or object, taking an object's or room's mode into account. */
export function profileOf(space: { kind?: CaptureKind; objectMode?: ObjectMode; roomMode?: RoomMode }): KindProfile {
  const kind = kindOf(space);
  if (kind === 'room' && space.roomMode === 'ar') return WALK_PROFILE;
  if (kind !== 'object') return KIND_PROFILES[kind];
  if (space.objectMode === 'hand') return HAND_PROFILE;
  if (space.objectMode === 'mat') return MAT_PROFILE;
  if (space.objectMode === 'ar') return AR_PROFILE;
  return KIND_PROFILES.object;
}

/** Whether the pattern places every photo with AR tracking (an object's rings, or a room walked round). */
export const usesAr = (pattern: CapturePattern) => pattern === 'ar' || pattern === 'walk';

/** Whether the pattern goes round the object in rings (walking, on the scan mat, or with AR tracking). */
export const hasRings = (pattern: CapturePattern) => pattern === 'orbit' || pattern === 'mat' || pattern === 'ar';

/** Spaces saved before kinds existed are rooms. */
export function kindOf(space: { kind?: CaptureKind }): CaptureKind {
  return space.kind ?? 'room';
}

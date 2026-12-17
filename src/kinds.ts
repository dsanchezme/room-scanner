import type { MeasureKey } from './db';

/**
 * Kinds of space. A kind exists only where it changes how the space is captured, which tape
 * measurements are asked for, or how the PC engine processes it; it is not just a label.
 *
 * | kind    | capture pattern                           | measurements            | processing hints          |
 * | ------- | ----------------------------------------- | ----------------------- | ------------------------- |
 * | room    | photosphere at 4 places                   | length, width, height   | exhaustive matching       |
 * | outdoor | photosphere at 6 places (bigger, open)    | length, width           | exhaustive, mask the sky  |
 * | stairs  | walking path: up, then down               | step rise, run, width   | sequential matching       |
 * | facade  | walking path along the sidewalk, 3 passes | facade width            | sequential, mask the sky  |
 * | object  | orbit: walk around it, 3 rings of heights | longest side (+ others) | exhaustive, crop object   |
 *
 * An `object` is not a space: it is a single thing (a table, a chair) scanned on its own, kept
 * in the object library rather than in a project (see `objects.ts`).
 */
export const SPACE_KINDS = ['room', 'outdoor', 'stairs', 'facade'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** Every kind of capture: the kinds of space plus a single object. */
export const CAPTURE_KINDS = [...SPACE_KINDS, 'object'] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];

export type CapturePattern = 'sphere' | 'path' | 'orbit';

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

export interface KindProfile {
  pattern: CapturePattern;
  /** Places for the photosphere pattern. */
  recommendedSpots: number;
  /** Walks for the path pattern. */
  passes: readonly PathPass[];
  /** Rings for the orbit pattern. */
  rings: readonly OrbitRing[];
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
  },
};

/** Spaces saved before kinds existed are rooms. */
export function kindOf(space: { kind?: CaptureKind }): CaptureKind {
  return space.kind ?? 'room';
}

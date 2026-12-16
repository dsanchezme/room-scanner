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
 */
export const SPACE_KINDS = ['room', 'outdoor', 'stairs', 'facade'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

export type CapturePattern = 'sphere' | 'path';

/** One walk of a path capture. `facingOffsetDeg` is relative to the heading at the start of the first pass. */
export interface PathPass {
  id: string;
  /** null: free heading (stairs follow the flight). A number: keep facing that direction. */
  facingOffsetDeg: number | null;
  /** Shots after which the pass counts as complete (the user may keep going). */
  minShots: number;
}

export interface KindProfile {
  pattern: CapturePattern;
  /** Places for the photosphere pattern. */
  recommendedSpots: number;
  /** Walks for the path pattern. */
  passes: readonly PathPass[];
  measures: readonly { key: MeasureKey; required: boolean }[];
  /** Written to the export so the PC engine can pick its settings. */
  processing: { matcher: 'exhaustive' | 'sequential'; maskSky: boolean };
}

export const KIND_PROFILES: Record<SpaceKind, KindProfile> = {
  room: {
    pattern: 'sphere',
    recommendedSpots: 4,
    passes: [],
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
    measures: [
      { key: 'facadeWidth', required: true },
      { key: 'door', required: false },
    ],
    processing: { matcher: 'sequential', maskSky: true },
  },
};

/** Spaces saved before kinds existed are rooms. */
export function kindOf(space: { kind?: SpaceKind }): SpaceKind {
  return space.kind ?? 'room';
}

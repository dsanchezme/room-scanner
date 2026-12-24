import { PcRunTracker, runProgress } from './pc-queue';
import type { PhoneStep } from './phone-object';
import type { RoomStep } from './room-model';

/**
 * Processing on the phone, the app's side: the state of each run, for every screen to show, and
 * how far along a run is. Runs use the same tracker and texts as PC runs (`pc-queue.ts`): the
 * phase is `process` and the step (`phase.<step>` in i18n) says what the phone is doing. Pure.
 */

export type PhoneRunStep = PhoneStep | RoomStep | 'segment' | 'features' | 'detect' | 'corners';

/**
 * Share of the whole run each step takes [ESTIMATED]: cutting the object out runs the model on
 * every photo, so it is the slowest step.
 */
const OBJECT_SPANS: Partial<Record<PhoneRunStep, [number, number]>> = {
  segment: [0, 0.5],
  mapper: [0.5, 0.75],
  // Objects turned in the hand: the photos are placed from their details instead of sensors.
  spin: [0.5, 0.75],
  shape: [0.75, 0.87],
  texture: [0.87, 0.97],
  analyze: [0.97, 1],
};

/**
 * The same for a room [ESTIMATED]: reading the photos and finding their corners, then crossing
 * them, are the slow steps; recognizing the furniture and the walls' pictures come next.
 */
const ROOM_SPANS: Partial<Record<PhoneRunStep, [number, number]>> = {
  features: [0, 0.3],
  detect: [0.3, 0.4],
  triangulate: [0.4, 0.6],
  walls: [0.6, 0.65],
  texture: [0.65, 0.88],
  openings: [0.88, 0.96],
  analyze: [0.96, 1],
};

/** Share of a room's run spent finding its corners in the photos, when that is done first. */
const CORNERS_SHARE = 0.4;

/**
 * Progress of the whole run (0–1) from the step and its own progress; `room` for a space, and
 * `corners` when its corners are found in the photos first (the depth model runs before the rest).
 */
export function phoneProgress(step: PhoneRunStep, fraction: number, room = false, corners = false): number {
  const f = Math.min(1, Math.max(0, fraction));
  if (room && corners) {
    if (step === 'corners') return CORNERS_SHARE * f;
    return CORNERS_SHARE + (1 - CORNERS_SHARE) * phoneProgress(step, f, true);
  }
  const [from, to] = (room ? ROOM_SPANS : OBJECT_SPANS)[step] ?? [0, 1];
  return from + (to - from) * f;
}

/** The app's one tracker of phone runs; `process` updates carry `phoneProgress` already. */
export const phoneRuns = new PcRunTracker((phase, fraction) =>
  phase === 'process' ? Math.min(1, Math.max(0, fraction)) : runProgress(phase, fraction),
);

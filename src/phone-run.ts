import { PcRunTracker, runProgress } from './pc-queue';
import type { PhoneStep } from './phone-object';

/**
 * Processing on the phone, the app's side: the state of each run, for every screen to show, and
 * how far along a run is. Runs use the same tracker and texts as PC runs (`pc-queue.ts`): the
 * phase is `process` and the step (`phase.<step>` in i18n) says what the phone is doing. Pure.
 */

export type PhoneRunStep = PhoneStep | 'segment';

/**
 * Share of the whole run each step takes [ESTIMATED]: cutting the object out runs the model on
 * every photo, so it is the slowest step.
 */
const SPANS: Record<PhoneRunStep, [number, number]> = {
  segment: [0, 0.5],
  mapper: [0.5, 0.75],
  // Objects turned in the hand: the photos are placed from their details instead of sensors.
  spin: [0.5, 0.75],
  shape: [0.75, 0.87],
  texture: [0.87, 0.97],
  analyze: [0.97, 1],
};

/** Progress of the whole run (0–1) from the step and its own progress. */
export function phoneProgress(step: PhoneRunStep, fraction: number): number {
  const [from, to] = SPANS[step];
  return from + (to - from) * Math.min(1, Math.max(0, fraction));
}

/** The app's one tracker of phone runs; `process` updates carry `phoneProgress` already. */
export const phoneRuns = new PcRunTracker((phase, fraction) =>
  phase === 'process' ? Math.min(1, Math.max(0, fraction)) : runProgress(phase, fraction),
);

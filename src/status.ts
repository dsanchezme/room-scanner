import { hasRings, profileOf, type CaptureKind, type ObjectMode, type RoomMode } from './kinds';
import { DEFAULT_ROWS } from './spots';

/**
 * Where a space stands in its four steps (capture, measure, process, view), and the small
 * summaries the lists show. Pure: the views pass in what they read from the database.
 */

export const STEPS = ['capture', 'measure', 'process', 'view'] as const;
export type Step = (typeof STEPS)[number];
export type StepState = 'done' | 'current' | 'todo';

/** What the status rules need to know about a space. */
export interface SpaceFacts {
  kind: CaptureKind;
  /** For an object: walked around or turned in the hand. */
  objectMode?: ObjectMode;
  /** For a room: photosphere or walked round with AR. */
  roomMode?: RoomMode;
  /** Photos stored per capture place or pass (index = `Shot.spot`). */
  shotsPerSpot: readonly number[];
  pendingRequired: number;
  /** When the capture last left the phone (Drive or .zip), if ever. */
  sentAt?: number;
  /** A processed 3D model of the space is on this device. */
  hasModel?: boolean;
}

export interface CaptureProgress {
  /** Places (photosphere), passes (walking path) or rings (orbit) with enough photos. */
  done: number;
  total: number;
  shots: number;
}

/** Shots a photosphere place needs to count as done: half of its target dots, as in capture. */
export const MIN_SHOTS_PER_PLACE = Math.ceil(DEFAULT_ROWS.reduce((sum, row) => sum + row.count, 0) / 2);

/**
 * Photos per planned step: steps opened after the plan's last one repeat it (the capture guides
 * them as the last round, turn or pass), so their photos count towards it.
 */
export function perPlannedStep(shotsPerSpot: readonly number[], planned: number): number[] {
  const counts = Array.from({ length: planned }, (_, i) => shotsPerSpot[i] ?? 0);
  if (planned > 0) for (let i = planned; i < shotsPerSpot.length; i++) counts[planned - 1] += shotsPerSpot[i] ?? 0;
  return counts;
}

/** The planned rounds, turns or passes of a capture; empty for photosphere places. */
function planOf(profile: ReturnType<typeof profileOf>): readonly { minShots: number }[] {
  if (hasRings(profile.pattern)) return profile.rings;
  if (profile.pattern === 'hand') return profile.turns;
  if (profile.pattern === 'path' || profile.pattern === 'walk') return profile.passes;
  return [];
}

export function captureProgress(
  space: CaptureKind | { kind: CaptureKind; objectMode?: ObjectMode; roomMode?: RoomMode },
  shotsPerSpot: readonly number[],
): CaptureProgress {
  const profile = profileOf(typeof space === 'string' ? { kind: space } : space);
  const shots = shotsPerSpot.reduce((sum, n) => sum + n, 0);
  const plan = planOf(profile);
  if (plan.length) {
    // Round, turn or pass i needs plan[i].minShots; extra ones count towards the last.
    const counts = perPlannedStep(shotsPerSpot, plan.length);
    const done = plan.filter((step, i) => counts[i] >= step.minShots).length;
    return { done, total: plan.length, shots };
  }
  const done = shotsPerSpot.filter((n) => n >= MIN_SHOTS_PER_PLACE).length;
  return { done: Math.min(done, profile.recommendedSpots), total: profile.recommendedSpots, shots };
}

/**
 * Where a capture opened again carries on: the first planned round, turn or pass that still lacks
 * photos, so reopening finishes it instead of adding an extra one the plan does not count; after
 * the whole plan (and for photosphere places), a new step after the last.
 */
export function resumeStep(
  space: { kind: CaptureKind; objectMode?: ObjectMode; roomMode?: RoomMode },
  shotsPerSpot: readonly number[],
): number {
  const plan = planOf(profileOf(space));
  const counts = perPlannedStep(shotsPerSpot, plan.length);
  const unfinished = plan.findIndex((step, i) => counts[i] < step.minShots);
  return unfinished >= 0 ? unfinished : shotsPerSpot.length;
}

/** State of each of the four steps. The first step that is not done is the current one. */
export function stepStates(facts: SpaceFacts): Record<Step, StepState> {
  const progress = captureProgress(facts, facts.shotsPerSpot);
  const done: Record<Step, boolean> = {
    capture: progress.done >= progress.total,
    measure: facts.pendingRequired === 0,
    process: facts.sentAt != null || facts.hasModel === true,
    view: facts.hasModel === true,
  };
  const current = STEPS.find((step) => !done[step]);
  return Object.fromEntries(
    STEPS.map((step) => [step, done[step] ? 'done' : step === current ? 'current' : 'todo']),
  ) as Record<Step, StepState>;
}

/** The step the space's main button leads to. */
export function nextStep(facts: SpaceFacts): Step {
  const states = stepStates(facts);
  return STEPS.find((step) => states[step] === 'current') ?? 'view';
}

/** Compact status for lists: how far along the space is. */
export type SpaceStatus = 'new' | 'capturing' | 'measuring' | 'ready' | 'sent' | 'modeled';

export function spaceStatus(facts: SpaceFacts): SpaceStatus {
  const progress = captureProgress(facts, facts.shotsPerSpot);
  if (facts.hasModel) return 'modeled';
  if (facts.sentAt != null) return 'sent';
  if (progress.done < progress.total) return progress.shots === 0 ? 'new' : 'capturing';
  if (facts.pendingRequired > 0) return 'measuring';
  return 'ready';
}

/** How many of the four step bars a list colours for a status: steps done plus the one under way. */
export function filledSteps(status: SpaceStatus): number {
  return { new: 0, capturing: 1, measuring: 2, ready: 2, sent: 3, modeled: 4 }[status];
}

/**
 * Groups spaces by floor, floors in natural order ("1" < "2" < "10" < "Sótano").
 * Spaces keep their order inside a floor.
 */
export function groupByFloor<T extends { floor: string }>(spaces: readonly T[]): { floor: string; spaces: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const space of spaces) {
    const floor = space.floor.trim();
    groups.set(floor, [...(groups.get(floor) ?? []), space]);
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...groups.entries()]
    .sort(([a], [b]) => collator.compare(a, b))
    .map(([floor, list]) => ({ floor, spaces: list }));
}

/** Count of spaces per status, for the project card's bar. */
export function statusCounts(statuses: readonly SpaceStatus[]): Record<SpaceStatus, number> {
  const counts: Record<SpaceStatus, number> = { new: 0, capturing: 0, measuring: 0, ready: 0, sent: 0, modeled: 0 };
  for (const status of statuses) counts[status]++;
  return counts;
}

/**
 * The space to offer under "Continue where you left off": the most recently changed one
 * that has been started and still has a step to do on the phone.
 */
export function resumeCandidate<T extends { status: SpaceStatus; updatedAt?: number }>(spaces: readonly T[]): T | null {
  return (
    spaces
      .filter((s) => s.updatedAt != null && (s.status === 'capturing' || s.status === 'measuring'))
      .sort((a, b) => b.updatedAt! - a.updatedAt!)[0] ?? null
  );
}

/** Index of the measurement to open first: the first pending required one, else the first pending, else 0. */
export function firstPendingIndex(measures: readonly { required: boolean; valueCm: number | null }[]): number {
  const required = measures.findIndex((m) => m.required && m.valueCm == null);
  if (required >= 0) return required;
  return Math.max(
    0,
    measures.findIndex((m) => m.valueCm == null),
  );
}

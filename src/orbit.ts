import { GUIDANCE, type Arrow, type GuidanceDecision } from './guidance';
import type { MessageKey } from './i18n';
import type { OrbitRing } from './kinds';
import { angleDiff, signedTurn } from './sensors';

/**
 * Guidance for the orbit pattern (scanning one object). The inverse of the photosphere: instead
 * of standing still and turning, the user walks around the object and keeps it in the middle of
 * the screen. Because the camera always faces the object, the compass heading says where around
 * it the user stands, and the pitch says at which height. Each ring is a set of headings (slots)
 * at one height; a photo is taken when the camera points at a pending slot from the right
 * height, steady and sharp. Pure, so every rule is unit tested.
 */

export const ORBIT_GUIDANCE = {
  ...GUIDANCE,
  /** Walking makes the phone shake more than turning on the spot. */
  minIntervalMs: 500,
  /**
   * How far from the middle the chosen object may be when a photo is taken (`offCenter` in
   * `selection.ts`: 0 in the middle, 1 at an edge). Beyond it, parts of it may fall outside.
   */
  maxOffCenter: 0.55,
} as const;

export interface OrbitSlot {
  id: number;
  headingDeg: number;
}

/** The pending slot closest to the camera heading. */
export interface OrbitAim {
  slot: OrbitSlot;
  /** Signed turn of the camera heading to the slot (positive = clockwise). */
  turnDeg: number;
}

/** Degrees between neighbouring slots of a ring. */
export const slotSpacing = (ring: Pick<OrbitRing, 'slots'>) => 360 / ring.slots;

/** Progress of one ring: which slots already have a photo. */
export class OrbitRingProgress {
  readonly slots: OrbitSlot[];
  private readonly done = new Set<number>();

  /** The first slot is where the camera points when the ring starts. */
  constructor(
    readonly ring: OrbitRing,
    startHeadingDeg: number,
  ) {
    const step = slotSpacing(ring);
    this.slots = Array.from({ length: ring.slots }, (_, id) => ({
      id,
      headingDeg: (((startHeadingDeg + id * step) % 360) + 360) % 360,
    }));
  }

  isDone(slot: OrbitSlot) {
    return this.done.has(slot.id);
  }

  get doneCount() {
    return this.done.size;
  }

  get complete() {
    return this.done.size === this.slots.length;
  }

  progress() {
    return this.done.size / this.slots.length;
  }

  /** The pending slot closest to `headingDeg`, or null when the ring is complete. */
  nearestPending(headingDeg: number): OrbitAim | null {
    let best: OrbitAim | null = null;
    for (const slot of this.slots) {
      if (this.done.has(slot.id)) continue;
      const turnDeg = signedTurn(headingDeg, slot.headingDeg);
      if (!best || Math.abs(turnDeg) < Math.abs(best.turnDeg)) best = { slot, turnDeg };
    }
    return best;
  }

  /**
   * Marks the slot a photo taken at `headingDeg` fills: the nearest pending one, if the heading
   * is inside its share of the circle. Returns it, or null.
   */
  markShot(headingDeg: number): OrbitSlot | null {
    const aim = this.nearestPending(headingDeg);
    if (!aim || Math.abs(aim.turnDeg) > slotSpacing(this.ring) / 2) return null;
    this.done.add(aim.slot.id);
    return aim.slot;
  }
}

/**
 * How far the camera pitch is outside the ring's band, in degrees: 0 inside it, negative when
 * the camera looks down more steeply than the ring wants, positive when it is too level.
 */
export function pitchOffBand(ring: Pick<OrbitRing, 'pitchDeg' | 'toleranceDeg'>, pitchDeg: number): number {
  const low = ring.pitchDeg - ring.toleranceDeg;
  const high = ring.pitchDeg + ring.toleranceDeg;
  if (pitchDeg < low) return pitchDeg - low;
  if (pitchDeg > high) return pitchDeg - high;
  return 0;
}

/**
 * Which way to walk to reach a slot. Facing the object, walking to the right moves the user
 * counter-clockwise around it (seen from above), which turns the camera heading down: so a
 * slot at a negative turn is reached by walking right.
 */
export function walkArrow(turnDeg: number): Arrow {
  return turnDeg < 0 ? 'right' : 'left';
}

export interface OrbitInput {
  frame: { sharpness: number; texture: number; clipped: number };
  sensorsAvailable: boolean;
  rotationRateDps: number;
  msSinceLastShot: number;
  ring: OrbitRing;
  pitchDeg: number | null;
  /** Nearest pending slot of the current ring, or null when the ring is complete. */
  aim: OrbitAim | null;
  isLastRing: boolean;
  /** The object the user chose by tapping it, as it is being followed; null when none was chosen. */
  target?: { lost: boolean; offCenter: number } | null;
}

const wait = (message: MessageKey, arrow: Arrow = null): GuidanceDecision => ({ shoot: false, message, arrow });

/** Rules are checked in priority order: the first one that applies wins. */
export function decideOrbit(input: OrbitInput, cfg = ORBIT_GUIDANCE): GuidanceDecision {
  if (!input.sensorsAvailable || input.pitchDeg == null) return wait('guide.noSensors');
  if (!input.aim) return wait(input.isLastRing ? 'guide.objectDone' : 'guide.ringDone');
  // Photos without the chosen object in them would only add someone else's furniture.
  if (input.target?.lost) return wait('guide.objectLost');

  // Height first: walking around at the wrong height fills nothing. Looking down too steeply
  // means the phone is too high (or too close) for this ring; too level, too low.
  const off = pitchOffBand(input.ring, input.pitchDeg);
  if (off < 0) return wait('guide.orbitLower', 'down');
  if (off > 0) return wait('guide.orbitHigher', 'up');

  if (Math.abs(input.aim.turnDeg) > cfg.alignRadiusDeg) return wait('guide.walkAround', walkArrow(input.aim.turnDeg));
  if (input.target && input.target.offCenter > cfg.maxOffCenter) return wait('guide.centerObject');
  if (input.rotationRateDps >= cfg.maxRotationDps) return wait('guide.holdStill');
  if (input.frame.sharpness < cfg.minSharpness) return wait('guide.waitSharp');

  const message: MessageKey =
    input.frame.clipped > cfg.maxClipped
      ? 'guide.glare'
      : input.frame.texture < cfg.minTexture
        ? 'guide.lowTexture'
        : 'guide.shooting';
  return { shoot: input.msSinceLastShot > cfg.minIntervalMs, message, arrow: null };
}

/** What the scan mat says about the latest preview frame (`mat.ts`). */
export interface MatFix {
  /** Camera height round the mat, as a pitch (negative: looking down). */
  pitchDeg: number;
  /** Where round the mat the camera is, as a heading. */
  headingDeg: number;
  /**
   * How fast that place changes, degrees per second (`matTurnRate`): the mat turned on a plate in
   * front of a still phone, or the phone walked round it. The phone's own sensors do not see the
   * mat turning, so this is what tells a turn too fast for sharp photos. Null when not known.
   */
  turnDps?: number | null;
}

/**
 * The turn speed is measured over at least `MIN_MS` (a degree of noise between two fixes a fifth
 * of a second apart would read as a fast turn), from fixes at most `MAX_MS` old.
 */
export const MAT_RATE = { MIN_MS: 450, MAX_MS: 1200 } as const;

/** A fix of the camera's place round the mat, `at` in milliseconds. */
export interface MatHeading {
  headingDeg: number;
  at: number;
}

/**
 * How fast the camera's place round the mat changes, degrees per second, from recent fixes
 * (oldest first) and the latest one; null until fixes span enough time to tell. Returns the
 * fixes to keep for next time as well.
 */
export function matTurnRate(
  recent: readonly MatHeading[],
  latest: MatHeading,
): { turnDps: number | null; recent: MatHeading[] } {
  const kept = [...recent, latest].filter((f) => latest.at - f.at <= MAT_RATE.MAX_MS);
  // The newest fix old enough to measure over: the speed now, not a second ago.
  const from = kept.filter((f) => latest.at - f.at >= MAT_RATE.MIN_MS).at(-1);
  const turnDps = from ? (angleDiff(latest.headingDeg, from.headingDeg) * 1000) / (latest.at - from.at) : null;
  return { turnDps, recent: kept };
}

export interface MatInput extends Omit<OrbitInput, 'sensorsAvailable' | 'pitchDeg'> {
  /** Null while the latest preview frames show too little of the mat to tell where the camera is. */
  mat: MatFix | null;
}

/**
 * Guidance on the scan mat: the orbit's rules, with the camera's place and height read from
 * the mat's markers in the preview instead of the compass and the tilt sensor. The mat can be
 * walked round or turned in front of a still phone, so the user is told both; a turn faster than
 * the phone may turn (`maxRotationDps`) blurs the photos, so it waits for a slower one.
 */
export function decideMat(input: MatInput, cfg = ORBIT_GUIDANCE): GuidanceDecision {
  if (!input.mat)
    return input.aim ? wait('guide.matFind') : decideOrbit({ ...input, sensorsAvailable: true, pitchDeg: 0 }, cfg);
  if (input.aim && (input.mat.turnDps ?? 0) >= cfg.maxRotationDps) return wait('guide.matSlower');
  const decision = decideOrbit({ ...input, sensorsAvailable: true, pitchDeg: input.mat.pitchDeg }, cfg);
  return decision.message === 'guide.walkAround' ? { ...decision, message: 'guide.matAround' } : decision;
}

export interface ArInput extends Omit<OrbitInput, 'sensorsAvailable' | 'pitchDeg'> {
  /** The camera's height round the object as a pitch, from AR tracking; null while tracking is lost. */
  pitchDeg: number | null;
  /** Share of the picture's width the object spans (`fillShare` in `ar.ts`), when its size is known. */
  fill?: number | null;
}

/**
 * How much of the picture the object should fill, as a share of its width [ESTIMATED]. Below
 * `tiny` its outline is a few dozen pixels and the outline model takes table patterns for it, so
 * nothing is shot until the user comes closer; below `low` photos go on with a hint to come
 * closer; above `high` parts of it fall outside, so nothing is shot.
 */
export const AR_FILL = { tiny: 0.12, low: 0.2, high: 0.8 } as const;

/**
 * Guidance with AR tracking: the orbit's rules, with where the camera is round the object and its
 * height measured by the phone's AR (`ar.ts`) instead of the compass and the tilt sensor.
 */
export function decideAr(input: ArInput, cfg = ORBIT_GUIDANCE): GuidanceDecision {
  if (input.pitchDeg == null)
    return input.aim ? wait('guide.arLost') : decideOrbit({ ...input, sensorsAvailable: true, pitchDeg: 0 }, cfg);
  const decision = decideOrbit({ ...input, sensorsAvailable: true, pitchDeg: input.pitchDeg }, cfg);
  if (input.fill == null || !input.aim || input.target?.lost) return decision;
  if (input.fill > AR_FILL.high) return wait('guide.arBack');
  if (input.fill < AR_FILL.tiny) return wait('guide.arCloser');
  // Too far is a hint, not a stop: the photo is still worth taking.
  if (input.fill < AR_FILL.low && (decision.shoot || decision.message === 'guide.shooting'))
    return { ...decision, message: 'guide.arCloser' };
  return decision;
}

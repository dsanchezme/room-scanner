import { signedTurn } from './sensors';
import { GUIDANCE, type Arrow, type GuidanceDecision } from './guidance';
import type { MessageKey } from './i18n';

/**
 * Guidance for the walking-path pattern (stairs, facades). Instead of filling a sphere of dots
 * from one place, the user walks and the app shoots once per step, or after a turn, so that
 * neighbouring photos overlap strongly and have parallax. Pure function, unit tested.
 */

export const PATH_GUIDANCE = {
  ...GUIDANCE,
  /** A turn this large counts as movement, e.g. at a landing or a winder step. */
  turnAsMoveDeg: 20,
  /** When a facing direction is required, allowed deviation from it. */
  facingToleranceDeg: 20,
  /** Steps make the phone shake: wait a bit longer between shots than in the sphere pattern. */
  minIntervalMs: 700,
} as const;

export interface PathInput {
  frame: { sharpness: number; texture: number; clipped: number };
  sensorsAvailable: boolean;
  rotationRateDps: number;
  msSinceLastShot: number;
  shotsInPass: number;
  minShotsInPass: number;
  isLastPass: boolean;
  /** Steps detected since the last shot. */
  stepsSinceLast: number;
  /** Heading change since the last shot, in degrees (absolute value is used). */
  turnSinceLastDeg: number;
  /** Signed offset from the required facing direction, or null when the pass has none. */
  facingErrorDeg: number | null;
}

const wait = (message: MessageKey, arrow: Arrow = null): GuidanceDecision => ({ shoot: false, message, arrow });

/** Turn needed from the current heading to the required facing (positive: turn right). */
export function facingError(headingDeg: number, referenceDeg: number, offsetDeg: number): number {
  return signedTurn(headingDeg, referenceDeg + offsetDeg);
}

export function decidePath(input: PathInput, cfg = PATH_GUIDANCE): GuidanceDecision {
  if (!input.sensorsAvailable) return wait('guide.noSensors');

  const error = input.facingErrorDeg;
  if (error != null && Math.abs(error) > cfg.facingToleranceDeg) {
    return wait('guide.faceFacade', error > 0 ? 'right' : 'left');
  }

  const moved = input.stepsSinceLast >= 1 || Math.abs(input.turnSinceLastDeg) >= cfg.turnAsMoveDeg;
  // The first photo of a pass needs no movement; every later one does, or it adds no parallax.
  if (input.shotsInPass > 0 && !moved) {
    if (input.shotsInPass < input.minShotsInPass) return wait('guide.takeStep');
    return wait(input.isLastPass ? 'guide.pathDone' : 'guide.passEnough');
  }
  if (input.rotationRateDps >= cfg.maxRotationDps) return wait('guide.holdStill');
  if (input.frame.sharpness < cfg.minSharpness) return wait('guide.waitSharp');

  return { shoot: input.msSinceLastShot > cfg.minIntervalMs, message: 'guide.shooting', arrow: null };
}

import { ALIGN_RADIUS_DEG, type Aim } from './spots';
import type { MessageKey } from './i18n';

/**
 * Capture guidance, photosphere style: the user aims the reticle at the nearest pending dot and
 * the app shoots as soon as the camera is on it, steady and in focus. Pure function, so every
 * rule is unit tested.
 */

export const GUIDANCE = {
  /** The camera must point within this angle of a dot to shoot. */
  alignRadiusDeg: ALIGN_RADIUS_DEG,
  /** Maximum rotation speed (deg/s) to shoot without motion blur. */
  maxRotationDps: 15,
  /** Absolute sharpness floor (variance of the Laplacian x 1e4 on the thumbnail). */
  minSharpness: 1,
  /** Minimum time between automatic shots. */
  minIntervalMs: 400,
  /** Above this fraction of blown-out pixels, warn about lamps or windows (but still shoot). */
  maxClipped: 0.15,
  /** Below this edge fraction, warn about blank surfaces (but still shoot). */
  minTexture: 0.03,
} as const;

export interface GuidanceInput {
  frame: { sharpness: number; texture: number; clipped: number };
  sensorsAvailable: boolean;
  rotationRateDps: number;
  msSinceLastShot: number;
  /** Nearest pending dot of the current spot, or null when the spot is complete. */
  aim: Aim | null;
  /** Spots finished before the current one. */
  spotsDone: number;
  recommendedSpots: number;
}

export type Arrow = 'left' | 'right' | 'up' | 'down' | null;

export interface GuidanceDecision {
  shoot: boolean;
  message: MessageKey;
  arrow: Arrow;
}

const wait = (message: MessageKey, arrow: Arrow = null): GuidanceDecision => ({ shoot: false, message, arrow });

/** Arrow towards the target: the larger of the horizontal and vertical offsets wins. */
export function arrowTowards(aim: Pick<Aim, 'turnDeg' | 'tiltDeg'>): Arrow {
  if (Math.abs(aim.turnDeg) >= Math.abs(aim.tiltDeg)) return aim.turnDeg > 0 ? 'right' : 'left';
  return aim.tiltDeg > 0 ? 'up' : 'down';
}

/** Rules are checked in priority order: the first one that applies wins. */
export function decide(input: GuidanceInput, cfg = GUIDANCE): GuidanceDecision {
  if (!input.sensorsAvailable) return wait('guide.noSensors');

  const { aim } = input;
  if (!aim) {
    // Spot complete: this one plus the earlier ones.
    return wait(input.spotsDone + 1 >= input.recommendedSpots ? 'guide.roomDone' : 'guide.spotDone');
  }
  if (aim.distanceDeg > cfg.alignRadiusDeg) return wait('guide.aimDot', arrowTowards(aim));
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

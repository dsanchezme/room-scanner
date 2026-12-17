import { GUIDANCE, type GuidanceDecision } from './guidance';
import type { MessageKey } from './i18n';

/**
 * Guidance for scanning a small object in the hand: the phone stays still (on a stack of books,
 * or held steady) and the user turns the object slowly in front of it, in three turns: upright,
 * on its side, upside down. The sensors cannot say how far the object turned, so the app looks
 * at the object itself: it keeps a tiny greyscale picture of it (`appearance`) and takes a photo
 * when that picture has changed enough since the last photo (the object turned), while it is not
 * changing fast right now (the object is not a blur). Pure, so every rule is unit tested.
 */

export const HAND_GUIDANCE = {
  ...GUIDANCE,
  /** The object moves, not the phone: above this phone rotation (deg/s) the views would mix both. */
  maxPhoneRotationDps: 12,
  /**
   * Change of the object's picture since the last photo before the next one [ESTIMATED: about
   * 15° of turn on a textured object in synthetic tests; to be tuned on real captures].
   */
  minChange: 0.25,
  /** Change between two looks (~150 ms apart) above which the object is turning too fast. */
  maxFrameChange: 0.45,
  /** How far from the middle the object may be (`offCenter` in `selection.ts`). */
  maxOffCenter: 0.5,
  /** A turned object needs a moment to settle and focus. */
  minIntervalMs: 600,
} as const;

/** Side of the object's picture used to compare views. */
export const APPEARANCE_SIDE = 24;

/**
 * The object's picture for comparing views: a side × side RGBA crop around it turned to grey
 * levels, lightly blurred, then normalized (zero mean, unit spread) so a change of light alone
 * barely counts.
 */
export function appearance(rgba: Uint8ClampedArray, side = APPEARANCE_SIDE): Float32Array {
  const n = side * side;
  if (rgba.length !== n * 4) throw new Error('Picture does not match its side');
  const grey = new Float32Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    grey[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    mean += grey[i];
  }
  // A light blur, so the box around the object shifting by a pixel or two between looks does not
  // count as a turn.
  const blurred = new Float32Array(n);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx < 0 || ny < 0 || nx >= side || ny >= side) continue;
          sum += grey[ny * side + nx];
          count++;
        }
      }
      blurred[y * side + x] = sum / count;
    }
  }
  grey.set(blurred);
  mean /= n;
  let spread = 0;
  for (const g of grey) spread += (g - mean) ** 2;
  spread = Math.sqrt(spread / n) || 1;
  for (let i = 0; i < n; i++) grey[i] = (grey[i] - mean) / spread;
  return grey;
}

/** How different two pictures are: mean absolute difference (0 = the same; about 1.1 for unrelated ones). */
export function appearanceChange(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error('Pictures of different sizes');
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export interface HandInput {
  frame: { sharpness: number; texture: number; clipped: number };
  sensorsAvailable: boolean;
  /** Rotation speed of the phone itself, deg/s. */
  rotationRateDps: number;
  msSinceLastShot: number;
  /** The chosen object as it is being followed; null when none could be chosen. */
  target: { lost: boolean; offCenter: number } | null;
  /** Change of the object's picture since the last photo; null before the first photo. */
  changeSinceShot: number | null;
  /** Change since the previous look; null on the first look. */
  changeSinceLook: number | null;
}

const wait = (message: MessageKey): GuidanceDecision => ({ shoot: false, message, arrow: null });

/** Rules are checked in priority order: the first one that applies wins. */
export function decideHand(input: HandInput, cfg = HAND_GUIDANCE): GuidanceDecision {
  // Without the object's outline the engine cannot tell it from the still background.
  if (!input.target) return wait('hand.needsObject');
  if (input.target.lost) return wait('guide.objectLost');
  if (input.sensorsAvailable && input.rotationRateDps >= cfg.maxPhoneRotationDps) return wait('hand.phoneStill');
  if (input.target.offCenter > cfg.maxOffCenter) return wait('guide.centerObject');
  if (input.changeSinceLook != null && input.changeSinceLook > cfg.maxFrameChange) return wait('hand.slower');
  if (input.changeSinceShot != null && input.changeSinceShot < cfg.minChange) return wait('hand.keepTurning');
  if (input.frame.sharpness < cfg.minSharpness) return wait('guide.waitSharp');
  const message: MessageKey = input.frame.clipped > cfg.maxClipped ? 'guide.glare' : 'guide.shooting';
  return { shoot: input.msSinceLastShot > cfg.minIntervalMs, message, arrow: null };
}

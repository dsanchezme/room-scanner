/**
 * Numbers from the AR tracking test (`views/ar-test.ts`): can this phone's AR (ARCore through
 * WebXR) place each photo instead of the scan mat? One sample per frame of the session; the
 * summary says how often the phone knew where it was, how smoothly, and how big the camera
 * picture is. Pure, so it is unit tested; the device code only feeds it.
 */

export interface ArSample {
  /** Frame time, milliseconds. */
  time: number;
  /** Where the phone is, meters, in the session's space; null when tracking is lost. */
  position: [number, number, number] | null;
  /** The position is a guess from the motion sensors only (tracking is limited). */
  emulated: boolean;
}

export interface ArSummary {
  seconds: number;
  frames: number;
  /** Frames per second. */
  fps: number;
  /**
   * Seconds from the first frame until the phone first knew where it was: ARCore needs a moment
   * (and some motion) to start. Null when it never did.
   */
  startSeconds: number | null;
  /**
   * Share of frames with a real position (not lost, not guessed), counted from the first one:
   * the start is reported apart, since it is a wait before scanning, not tracking that failed.
   */
  trackedShare: number;
  /** Times tracking was lost after being good. */
  losses: number;
  /** Distance the phone moved while tracked, meters. */
  pathMeters: number;
  /**
   * Largest jump between two tracked frames, meters: tracking that corrects itself jumps, and
   * a jump moves every photo taken after it.
   */
  largestJumpMeters: number;
}

/** A jump larger than this between two frames (~1/30 s apart) is not hand motion [ESTIMATED: 1.5 m/s]. */
export const JUMP_SPEED = 1.5;

export class ArStats {
  private readonly samples: ArSample[] = [];

  add(sample: ArSample) {
    this.samples.push(sample);
  }

  get count() {
    return this.samples.length;
  }

  summary(): ArSummary {
    const s = this.samples;
    const seconds = s.length > 1 ? (s[s.length - 1].time - s[0].time) / 1000 : 0;
    const first = s.findIndex((sample) => sample.position != null && !sample.emulated);
    let tracked = 0;
    let losses = 0;
    let path = 0;
    let largestJump = 0;
    let wasTracked = false;
    let last: ArSample | null = null;
    for (const sample of s) {
      const good = sample.position != null && !sample.emulated;
      if (good) tracked++;
      if (wasTracked && !good) losses++;
      if (good && last?.position) {
        const step = Math.hypot(...sample.position!.map((v, k) => v - last!.position![k]));
        const dt = Math.max(1e-3, (sample.time - last.time) / 1000);
        if (step / dt > JUMP_SPEED) largestJump = Math.max(largestJump, step);
        else path += step;
      }
      last = good ? sample : null;
      wasTracked = good;
    }
    return {
      seconds,
      frames: s.length,
      fps: seconds > 0 ? (s.length - 1) / seconds : 0,
      startSeconds: first < 0 ? null : (s[first].time - s[0].time) / 1000,
      trackedShare: first < 0 ? 0 : tracked / (s.length - first),
      losses,
      pathMeters: path,
      largestJumpMeters: largestJump,
    };
  }
}

/** Shortest side of the camera picture for photos good enough to model from [ESTIMATED]. */
export const MIN_CAMERA_SIDE = 720;
/** Share of frames tracked for AR to be worth a capture mode [ESTIMATED]. */
export const MIN_TRACKED_SHARE = 0.9;

/**
 * What the test says about a capture mode without the mat: 'good' when tracking held and the
 * camera picture is big enough for photos; 'smallImage' when tracking is fine but the picture
 * is too small (or not given); 'poorTracking' otherwise.
 */
export function arVerdict(
  summary: ArSummary,
  camera: { width: number; height: number } | null,
): 'good' | 'smallImage' | 'poorTracking' {
  if (summary.frames < 30 || summary.trackedShare < MIN_TRACKED_SHARE || summary.largestJumpMeters > 0.05)
    return 'poorTracking';
  if (!camera || Math.min(camera.width, camera.height) < MIN_CAMERA_SIDE) return 'smallImage';
  return 'good';
}

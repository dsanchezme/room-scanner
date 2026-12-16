/**
 * Phone sensors: where the camera points (compass and tilt), whether the phone is still,
 * and a simple step counter that tells "walking" apart from "turning on the spot".
 */

export interface SensorState {
  /** Compass heading of the camera, 0..360 (clockwise from the sensor's reference north). */
  headingDeg: number | null;
  /** 0 = camera level with the horizon, positive = up, negative = down. */
  pitchDeg: number | null;
  /** Rotation speed in degrees per second. */
  rotationRateDps: number;
  /** Steps counted since the sensors started. */
  steps: number;
  available: boolean;
}

/**
 * Direction the back camera points to, from DeviceOrientationEvent angles (degrees).
 *
 * Uses the full rotation R = Rz(alpha)·Rx(beta)·Ry(gamma) (W3C convention, world frame x = east,
 * y = north, z = up) applied to the camera axis (0, 0, -1). Unlike reading `alpha` directly, this
 * stays correct when the phone is held upright, where alpha and gamma are coupled.
 */
export function cameraDirection(alpha: number, beta: number, gamma: number) {
  const rad = Math.PI / 180;
  const [a, b, g] = [alpha * rad, beta * rad, gamma * rad];
  const x = -Math.cos(a) * Math.sin(g) - Math.sin(a) * Math.sin(b) * Math.cos(g);
  const y = -Math.sin(a) * Math.sin(g) + Math.cos(a) * Math.sin(b) * Math.cos(g);
  const z = -Math.cos(b) * Math.cos(g);
  const headingDeg = (((Math.atan2(x, y) / rad) % 360) + 360) % 360;
  const pitchDeg = Math.asin(Math.max(-1, Math.min(1, z))) / rad + 0; // + 0 turns -0 into 0
  return { headingDeg, pitchDeg };
}

/**
 * Peak-based step detector over the acceleration magnitude.
 * A step is a peak above the running mean, at least `minIntervalMs` after the previous one.
 */
export class StepDetector {
  steps = 0;
  private mean = 9.81;
  private lastStepAt = -Infinity;
  private above = false;

  constructor(
    private readonly threshold = 1.2,
    private readonly minIntervalMs = 300,
  ) {}

  push(magnitude: number, nowMs: number) {
    this.mean = this.mean * 0.9 + magnitude * 0.1;
    if (!this.above && magnitude > this.mean + this.threshold && nowMs - this.lastStepAt > this.minIntervalMs) {
      this.above = true;
      this.lastStepAt = nowMs;
      this.steps++;
    } else if (this.above && magnitude < this.mean) {
      this.above = false;
    }
    return this.steps;
  }
}

export function createSensors() {
  const state: SensorState = { headingDeg: null, pitchDeg: null, rotationRateDps: 0, steps: 0, available: false };
  const stepDetector = new StepDetector();

  const onOrientation = (e: DeviceOrientationEvent) => {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    state.available = true;
    Object.assign(state, cameraDirection(e.alpha, e.beta, e.gamma));
  };

  const onMotion = (e: DeviceMotionEvent) => {
    const r = e.rotationRate;
    if (r) state.rotationRateDps = Math.hypot(r.alpha ?? 0, r.beta ?? 0, r.gamma ?? 0);
    const a = e.accelerationIncludingGravity;
    if (a?.x != null && a.y != null && a.z != null) {
      state.steps = stepDetector.push(Math.hypot(a.x, a.y, a.z), performance.now());
    }
  };

  return {
    state,
    async start() {
      // iOS requires an explicit permission request; Android does not.
      const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
      if (typeof DOE.requestPermission === 'function') await DOE.requestPermission();
      addEventListener('deviceorientation', onOrientation);
      addEventListener('devicemotion', onMotion);
    },
    stop() {
      removeEventListener('deviceorientation', onOrientation);
      removeEventListener('devicemotion', onMotion);
    },
  };
}

/** Smallest absolute difference between two angles, in degrees (0..180). */
export function angleDiff(a: number, b: number) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Signed turn from `from` to `to`, in degrees (-180..180]; positive = turn right. */
export function signedTurn(from: number, to: number) {
  const d = ((((to - from) % 360) + 540) % 360) - 180;
  return d === -180 ? 180 : d;
}

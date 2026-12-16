import { signedTurn } from './sensors';

/**
 * Capture plan, photosphere style. At each *spot* the user turns around and aims a reticle at a
 * ring of target dots; every dot hit is one photo. A full sphere from a single spot has no depth
 * information, so the room is captured from several spots (e.g. near each corner): the parallax
 * between spots is what lets the reconstruction recover 3D geometry.
 */

export interface TargetRow {
  pitchDeg: number;
  count: number;
}

/**
 * Rows of target dots. Spacing is ~36° horizontally on the horizon for a portrait phone camera
 * (~50° horizontal field of view), which keeps about 30 % overlap between neighbouring photos.
 */
export const DEFAULT_ROWS: readonly TargetRow[] = [
  { pitchDeg: 45, count: 6 },
  { pitchDeg: 0, count: 10 },
  { pitchDeg: -45, count: 6 },
];

/** Spots per room: the app suggests this many, and the room counts as complete after it. */
export const RECOMMENDED_SPOTS = 4;

/** A target counts as hit when the camera points within this angle of it. */
export const ALIGN_RADIUS_DEG = 7;

export interface Target {
  id: number;
  headingDeg: number;
  pitchDeg: number;
}

export interface Aim {
  target: Target;
  /** Signed horizontal turn to the target (positive = right). */
  turnDeg: number;
  /** Signed vertical tilt to the target (positive = up). */
  tiltDeg: number;
  /** Angular distance between camera direction and target, in degrees. */
  distanceDeg: number;
}

/** Great-circle angle between two directions given as heading/pitch, in degrees. */
export function angularDistance(h1: number, p1: number, h2: number, p2: number) {
  const rad = Math.PI / 180;
  const cos =
    Math.sin(p1 * rad) * Math.sin(p2 * rad) + Math.cos(p1 * rad) * Math.cos(p2 * rad) * Math.cos((h1 - h2) * rad);
  return Math.acos(Math.max(-1, Math.min(1, cos))) / rad;
}

/** Builds the target dots for a spot, with the first dot of the horizon row straight ahead. */
export function buildTargets(startHeadingDeg: number, rows: readonly TargetRow[] = DEFAULT_ROWS): Target[] {
  const targets: Target[] = [];
  for (const row of rows) {
    // Offset alternate rows by half a step so photos interleave and overlap better.
    const step = 360 / row.count;
    const offset = row.pitchDeg === 0 ? 0 : step / 2;
    for (let i = 0; i < row.count; i++) {
      targets.push({
        id: targets.length,
        headingDeg: (((startHeadingDeg + offset + i * step) % 360) + 360) % 360,
        pitchDeg: row.pitchDeg,
      });
    }
  }
  return targets;
}

export class Spot {
  readonly targets: Target[];
  private readonly done = new Set<number>();

  constructor(
    readonly index: number,
    startHeadingDeg: number,
    rows: readonly TargetRow[] = DEFAULT_ROWS,
  ) {
    this.targets = buildTargets(startHeadingDeg, rows);
  }

  isDone(target: Target) {
    return this.done.has(target.id);
  }

  get doneCount() {
    return this.done.size;
  }

  get complete() {
    return this.done.size === this.targets.length;
  }

  progress() {
    return this.done.size / this.targets.length;
  }

  /** The pending target closest to where the camera points, or null when the spot is complete. */
  nearestPending(headingDeg: number, pitchDeg: number): Aim | null {
    let best: Aim | null = null;
    for (const target of this.targets) {
      if (this.done.has(target.id)) continue;
      const distanceDeg = angularDistance(headingDeg, pitchDeg, target.headingDeg, target.pitchDeg);
      if (!best || distanceDeg < best.distanceDeg) {
        best = {
          target,
          distanceDeg,
          turnDeg: signedTurn(headingDeg, target.headingDeg),
          tiltDeg: target.pitchDeg - pitchDeg,
        };
      }
    }
    return best;
  }

  /** Marks the target hit by a photo taken in this direction. Returns it, or null if none was close. */
  markShot(headingDeg: number, pitchDeg: number, radiusDeg = ALIGN_RADIUS_DEG): Target | null {
    const aim = this.nearestPending(headingDeg, pitchDeg);
    if (!aim || aim.distanceDeg > radiusDeg) return null;
    this.done.add(aim.target.id);
    return aim.target;
  }
}

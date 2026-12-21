import type { Vec3 } from './hull';

/**
 * Keeping a traced outline on the room while the AR tracking corrects itself (pure).
 *
 * ARCore keeps refining its map of the room. When it corrects a drift, or finds its place again
 * after losing it for a moment, the whole session space shifts a little: a corner kept as fixed
 * coordinates then sits beside the real corner. An AR anchor is a point ARCore moves along with
 * its corrections, so each corner of a trace is anchored where it was marked and read back from
 * its anchor every frame (`plan-trace.ts`, `ar-session.ts`). A corner whose anchor is not tracked
 * this frame (or not made yet) moves with the anchors that are, as one rigid piece: turned about
 * the vertical and shifted, never stretched.
 *
 * The same anchors tell whether the outline can still be trusted after the tracking was lost or
 * jumped: while enough of them are tracked it followed the room and nothing needs doing; only
 * when they stay lost is the user asked to realign it by hand.
 */

export const ANCHORS = {
  /**
   * Anchors tracked (or every anchor, when fewer were made) for the outline to count as held:
   * two fix its turn as well as its place.
   */
  minTracked: 2,
  /**
   * Too few anchors tracked this long (ms, the camera tracked all along) means the outline
   * slipped: after the tracking comes back, or a flicker of ARCore's, they may take a moment.
   */
  settleMs: 2000,
  /** Two anchors closer than this (meters, seen from above) give no turn: only a shift is taken. */
  minSpanM: 0.3,
};

/** Where the anchored points are now, and how far their floor rose or fell (meters). */
export interface Followed {
  points: Vec3[];
  dy: number;
}

/**
 * Moves `points` (where they were last frame) to where their anchors are now: `now[i]` is the
 * position of point i's anchor this frame, or null when it has none or it is not tracked. A point
 * without a tracked anchor moves with the tracked ones as one rigid piece: shifted with one
 * anchor; turned about the vertical and shifted with two or more far enough apart. With none
 * tracked, nothing moves.
 */
export function followAnchors(points: readonly Vec3[], now: readonly (Vec3 | null)[], cfg = ANCHORS): Followed {
  const pairs: { was: Vec3; is: Vec3 }[] = [];
  points.forEach((was, i) => {
    const is = now[i];
    if (is) pairs.push({ was, is });
  });
  if (!pairs.length) return { points: points.map(copy), dy: 0 };
  const move = rigidFit(pairs, cfg);
  return {
    points: points.map((p, i) => (now[i] ? copy(now[i]) : move(p))),
    dy: pairs.reduce((sum, { was, is }) => sum + is[1] - was[1], 0) / pairs.length,
  };
}

/** What the anchors say of the outline after the tracking was lost or jumped. */
export type AnchorHold =
  /** No anchors: this phone does not offer them (or none was made yet); the old checks apply. */
  | 'none'
  /** Enough are tracked: the outline followed the room. */
  | 'held'
  /** Too few are tracked, but only for a moment. */
  | 'settling'
  /** Too few have been tracked for a while: the outline may be off. */
  | 'slipped';

/** Whether this many anchors tracked, out of `anchored` made, hold the outline. */
export function enoughAnchors(anchored: number, tracked: number, cfg = ANCHORS): boolean {
  return tracked >= Math.min(cfg.minTracked, anchored);
}

/**
 * Whether the outline is held by its anchors: `anchored` anchors made, `tracked` of them tracked
 * this frame, and too few of them tracked for `shortForMs` (ms) while the camera was tracked.
 */
export function anchorHold(anchored: number, tracked: number, shortForMs: number, cfg = ANCHORS): AnchorHold {
  if (anchored <= 0) return 'none';
  if (enoughAnchors(anchored, tracked, cfg)) return 'held';
  return shortForMs < cfg.settleMs ? 'settling' : 'slipped';
}

const copy = (p: Vec3): Vec3 => [p[0], p[1], p[2]];

/**
 * The rigid move (a turn about the vertical, then a shift) that best carries the `was` points onto
 * the `is` points, seen from above (least squares), and the mean rise in height.
 */
function rigidFit(pairs: readonly { was: Vec3; is: Vec3 }[], cfg: typeof ANCHORS): (p: Vec3) => Vec3 {
  const n = pairs.length;
  const mean = (pick: (pair: { was: Vec3; is: Vec3 }) => number) => pairs.reduce((s, q) => s + pick(q), 0) / n;
  const [wx, wy, wz] = [mean((q) => q.was[0]), mean((q) => q.was[1]), mean((q) => q.was[2])];
  const [ix, iy, iz] = [mean((q) => q.is[0]), mean((q) => q.is[1]), mean((q) => q.is[2])];
  // The turn from the spread of the points about their middles (2D Procrustes).
  let dot = 0;
  let cross = 0;
  let spread = 0;
  for (const { was, is } of pairs) {
    const [ax, az] = [was[0] - wx, was[2] - wz];
    const [bx, bz] = [is[0] - ix, is[2] - iz];
    dot += ax * bx + az * bz;
    cross += ax * bz - az * bx;
    spread = Math.max(spread, Math.hypot(ax, az) * 2);
  }
  const turn = spread >= cfg.minSpanM ? Math.atan2(cross, dot) : 0;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return ([x, y, z]) => {
    const [ax, az] = [x - wx, z - wz];
    return [ix + ax * cos - az * sin, y + iy - wy, iz + ax * sin + az * cos];
  };
}

import { cameraCenter, type ArPlace } from './ar';
import type { GuidanceDecision } from './guidance';
import type { MessageKey } from './i18n';

/**
 * Guidance for scanning a room with AR tracking (`walk` pattern): the user walks slowly round the
 * room filming the walls, and a photo is taken each time the phone has moved or turned enough
 * since the last one, steady and sharp. Walking gives the depth a photosphere cannot (photos from
 * one spot share no baseline), and AR tracking gives every photo's pose in meters, so the PC
 * engine needs neither tape nor luck to place them. Pure, so every rule is unit tested.
 *
 * Coverage: the directions the photos looked in, as 12 headings × 3 heights (floor, walls,
 * ceiling). The walls band matters most; the other two need fewer photos.
 */

export const WALK = {
  /** A new photo after this much movement (meters)… */
  minMoveM: 0.25,
  /** …or this much turning (degrees) since the last one. */
  minTurnDeg: 12,
  /** Faster turning than this blurs the photo (degrees per second). */
  maxRotationDps: 30,
  /** Sharpness floor (variance of the Laplacian × 1e4 on the thumbnail), as for the other patterns. */
  minSharpness: 1,
  minIntervalMs: 500,
  /** Below this edge share a photo counts as plain (a blank wall, glass). */
  minTexture: 0.03,
  maxClipped: 0.15,
  /** This many plain photos in a row: warn that the room will not work as it is. */
  plainStreak: 5,
  /** Looking more than this far down (or up) counts as looking at the floor (or ceiling). */
  bandDeg: 25,
  /** Heading sectors of the coverage. */
  sectors: 12,
} as const;

export const WALK_BANDS = ['floor', 'walls', 'ceiling'] as const;
export type WalkBand = (typeof WALK_BANDS)[number];
/** What a traced room's walk asks for on a wall: all of it, or only its top or its bottom. */
export type WallNeed = 'wall' | 'wallTop' | 'wallBottom';

/** How far apart two poses are: meters between the cameras and degrees between their directions. */
export function moveBetween(a: ArPlace, b: ArPlace): { meters: number; degrees: number } {
  const [ca, cb] = [cameraCenter(a), cameraCenter(b)];
  let trace = 0;
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) trace += a.view[c * 4 + r] * b.view[c * 4 + r];
  const angle = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
  return {
    meters: Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]),
    degrees: (angle * 180) / Math.PI,
  };
}

/** Where a camera looks: heading (degrees clockwise from the session's −Z) and pitch (negative: down). */
export function lookOf(place: ArPlace): { headingDeg: number; pitchDeg: number } {
  // The camera looks along −Z of its own frame: the view matrix's third column, negated.
  const [x, y, z] = [-place.view[8], -place.view[9], -place.view[10]];
  return {
    headingDeg: ((((Math.atan2(x, -z) * 180) / Math.PI) % 360) + 360) % 360,
    pitchDeg: (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI,
  };
}

/** Which directions the photos of a walk have looked in. */
export class WalkCoverage {
  private readonly seen = new Map<WalkBand, Set<number>>(WALK_BANDS.map((b) => [b, new Set<number>()]));

  /** Shares of each band's headings needed: all round the walls, half of the floor and ceiling. */
  static readonly NEEDED: Record<WalkBand, number> = { floor: 0.5, walls: 1, ceiling: 0.5 };

  add(place: ArPlace) {
    const { headingDeg, pitchDeg } = lookOf(place);
    const band: WalkBand = pitchDeg < -WALK.bandDeg ? 'floor' : pitchDeg > WALK.bandDeg ? 'ceiling' : 'walls';
    this.seen.get(band)!.add(Math.floor(headingDeg / (360 / WALK.sectors)) % WALK.sectors);
  }

  /** Share of a band's headings seen (0–1). */
  share(band: WalkBand) {
    return this.seen.get(band)!.size / WALK.sectors;
  }

  /** Overall progress (0–1): each band counts up to what it needs, walls twice. */
  progress() {
    const part = (b: WalkBand) => Math.min(1, this.share(b) / WalkCoverage.NEEDED[b]);
    return (2 * part('walls') + part('floor') + part('ceiling')) / 4;
  }

  /** The band that most needs photos, or null when every band has what it needs. */
  missing(): WalkBand | null {
    const lack = WALK_BANDS.map((b) => ({ b, lack: WalkCoverage.NEEDED[b] - this.share(b) })).filter((x) => x.lack > 0);
    if (!lack.length) return null;
    return lack.sort((x, y) => (x.b === 'walls' ? -1 : y.b === 'walls' ? 1 : y.lack - x.lack))[0].b;
  }
}

export interface WalkInput {
  /** The current pose, or null while AR tracking is lost. */
  now: ArPlace | null;
  /** The pose of the last photo, or null before the first. */
  last: ArPlace | null;
  frame: { sharpness: number; texture: number; clipped: number };
  rotationRateDps: number;
  msSinceLastShot: number;
  /** Plain photos in a row, most recent last (`plainStreak`). */
  plainInARow: number;
  /**
   * What most needs photos: a band (`WalkCoverage.missing`), or with a traced room
   * (`RoomCoverage.missing` in `wall-coverage.ts`) `wall` for the wall shown on the small plan,
   * or `wallTop` / `wallBottom` when only its top or its bottom is missing (`wallGap`).
   */
  missing: WalkBand | WallNeed | null;
}

const wait = (message: MessageKey): GuidanceDecision => ({ shoot: false, message, arrow: null });

/** Whether the phone has moved or turned enough since the last photo for a new one. */
export function farEnough(last: ArPlace | null, now: ArPlace, cfg = WALK): boolean {
  if (!last) return true;
  const { meters, degrees } = moveBetween(last, now);
  return meters >= cfg.minMoveM || degrees >= cfg.minTurnDeg;
}

/** Rules in priority order: the first one that applies wins. */
export function decideWalk(input: WalkInput, cfg = WALK): GuidanceDecision {
  if (!input.now) return wait('walk.lost');
  if (input.plainInARow >= cfg.plainStreak) {
    // Still shoot (the user may be passing a blank stretch), but say plainly that it will fail.
    return decideShot(input, cfg, 'walk.plainWalls');
  }
  return decideShot(input, cfg, null);
}

function decideShot(input: WalkInput, cfg: typeof WALK, warning: MessageKey | null): GuidanceDecision {
  if (input.rotationRateDps >= cfg.maxRotationDps) return wait(warning ?? 'walk.slower');
  if (input.frame.sharpness < cfg.minSharpness) return wait(warning ?? 'guide.waitSharp');
  const ready = farEnough(input.last, input.now!, cfg) && input.msSinceLastShot > cfg.minIntervalMs;
  if (ready) {
    const message: MessageKey =
      warning ??
      (input.frame.clipped > cfg.maxClipped
        ? 'guide.glare'
        : input.frame.texture < cfg.minTexture
          ? 'guide.lowTexture'
          : 'guide.shooting');
    return { shoot: true, message, arrow: null };
  }
  if (warning) return wait(warning);
  if (input.missing === 'floor') return wait('walk.lookDown');
  if (input.missing === 'ceiling') return wait('walk.lookUp');
  if (input.missing === 'wall') return wait('walk.coverWall');
  if (input.missing === 'wallTop') return wait('walk.coverWallTop');
  if (input.missing === 'wallBottom') return wait('walk.coverWallBottom');
  if (input.missing === null) return wait('walk.done');
  return wait('walk.keepWalking');
}

/** Counts the plain photos at the end of a run: the streak `decideWalk` warns about. */
export function plainStreak(textures: readonly number[], cfg = WALK): number {
  let n = 0;
  for (let i = textures.length - 1; i >= 0 && textures[i] < cfg.minTexture; i--) n++;
  return n;
}

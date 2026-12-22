import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import { newRoom } from '../src/db';
import { profileOf, usesAr, WALK_PROFILE } from '../src/kinds';
import { captureProgress } from '../src/status';
import {
  decideWalk,
  farEnough,
  lookOf,
  moveBetween,
  plainStreak,
  WALK,
  WalkCoverage,
  type WalkInput,
} from '../src/walk';

/** A pose at `c` looking at heading `headingDeg` (clockwise from −Z) and `pitchDeg` (negative: down). */
function place(c: [number, number, number], headingDeg: number, pitchDeg = 0): ArPlace {
  const [h, p] = [(headingDeg * Math.PI) / 180, (pitchDeg * Math.PI) / 180];
  const forward = [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
  const right = [Math.cos(h), 0, Math.sin(h)];
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  // Columns: right, up, back (−forward), center.
  return { view: [...right, 0, ...up, 0, ...forward.map((v) => -v), 0, ...c, 1], projection: [] };
}

const sharp = { sharpness: 5, texture: 0.2, clipped: 0 };
const input = (over: Partial<WalkInput> = {}): WalkInput => ({
  now: place([0, 1.4, 0], 0),
  last: null,
  frame: sharp,
  rotationRateDps: 5,
  msSinceLastShot: 10_000,
  plainInARow: 0,
  missing: 'walls',
  ...over,
});

describe('moveBetween and lookOf', () => {
  it('measures meters moved and degrees turned', () => {
    const m = moveBetween(place([0, 1.4, 0], 0), place([0.3, 1.4, 0.4], 30));
    expect(m.meters).toBeCloseTo(0.5, 9);
    expect(m.degrees).toBeCloseTo(30, 6);
  });

  it('reads heading and pitch back', () => {
    const look = lookOf(place([0, 0, 0], 135, -40));
    expect(look.headingDeg).toBeCloseTo(135, 6);
    expect(look.pitchDeg).toBeCloseTo(-40, 6);
  });
});

describe('farEnough', () => {
  it('asks for a new photo after 25 cm or 12°, not before', () => {
    const last = place([0, 1.4, 0], 0);
    expect(farEnough(null, last)).toBe(true);
    expect(farEnough(last, place([0.1, 1.4, 0], 5))).toBe(false);
    expect(farEnough(last, place([0.26, 1.4, 0], 0))).toBe(true);
    expect(farEnough(last, place([0, 1.4, 0], 13))).toBe(true);
  });
});

describe('decideWalk', () => {
  it('shoots when the phone moved enough, steady and sharp', () => {
    expect(decideWalk(input())).toEqual({ shoot: true, message: 'guide.shooting', arrow: null });
  });

  it('waits while tracking is lost, the phone turns fast or the picture is blurry', () => {
    expect(decideWalk(input({ now: null })).message).toBe('walk.lost');
    expect(decideWalk(input({ rotationRateDps: 45 })).message).toBe('walk.slower');
    expect(decideWalk(input({ frame: { ...sharp, sharpness: 0.2 } })).message).toBe('guide.waitSharp');
    expect(decideWalk(input({ msSinceLastShot: 100 })).shoot).toBe(false);
  });

  it('says what is missing between photos', () => {
    const now = place([0, 1.4, 0], 0);
    const still = { now, last: now };
    expect(decideWalk(input({ ...still, missing: 'walls' })).message).toBe('walk.keepWalking');
    expect(decideWalk(input({ ...still, missing: 'ceiling' })).message).toBe('walk.lookUp');
    expect(decideWalk(input({ ...still, missing: 'floor' })).message).toBe('walk.lookDown');
    expect(decideWalk(input({ ...still, missing: 'wall' })).message).toBe('walk.coverWall');
    expect(decideWalk(input({ ...still, missing: 'wallTop' })).message).toBe('walk.coverWallTop');
    expect(decideWalk(input({ ...still, missing: 'wallBottom' })).message).toBe('walk.coverWallBottom');
    expect(decideWalk(input({ ...still, missing: null })).message).toBe('walk.done');
  });

  it('warns at once when the walls are too plain, and still shoots', () => {
    const decision = decideWalk(input({ plainInARow: WALK.plainStreak }));
    expect(decision).toEqual({ shoot: true, message: 'walk.plainWalls', arrow: null });
  });
});

describe('plainStreak', () => {
  it('counts the plain photos at the end only', () => {
    expect(plainStreak([0.01, 0.2, 0.01, 0.02])).toBe(2);
    expect(plainStreak([0.2])).toBe(0);
  });
});

describe('WalkCoverage', () => {
  it('needs the walls all round, and half of the floor and ceiling', () => {
    const c = new WalkCoverage();
    expect(c.missing()).toBe('walls');
    for (let h = 0; h < 360; h += 30) c.add(place([0, 1.4, 0], h + 1));
    expect(c.share('walls')).toBe(1);
    expect(c.progress()).toBe(0.5);
    for (let h = 0; h < 180; h += 30) c.add(place([0, 1.4, 0], h + 1, 40));
    expect(c.missing()).toBe('floor');
    for (let h = 0; h < 180; h += 30) c.add(place([0, 1.4, 0], h + 1, -40));
    expect(c.missing()).toBeNull();
    expect(c.progress()).toBe(1);
  });
});

describe('a room walked with AR', () => {
  it('uses the walk pattern with optional tape values, only when created so', () => {
    const room = newRoom('p', 'Bedroom', '1', 'room', 0, 'ar');
    expect(room.roomMode).toBe('ar');
    expect(profileOf(room)).toBe(WALK_PROFILE);
    expect(room.measures.every((m) => !m.required)).toBe(true);
    expect(usesAr('walk')).toBe(true);
    expect(profileOf(newRoom('p', 'Bedroom', '1'))).not.toBe(WALK_PROFILE);
    // Only indoor rooms are walked: other kinds ignore the mode.
    expect(newRoom('p', 'Garden', '1', 'outdoor', 0, 'ar').roomMode).toBeUndefined();
  });

  it('counts the walk as done after its minimum photos', () => {
    const space = { kind: 'room' as const, roomMode: 'ar' as const };
    expect(captureProgress(space, [59])).toEqual({ done: 0, total: 1, shots: 59 });
    expect(captureProgress(space, [60])).toEqual({ done: 1, total: 1, shots: 60 });
  });
});

import { describe, expect, it } from 'vitest';
import { arrowTowards, decide, GUIDANCE, type GuidanceInput } from '../src/guidance';
import type { Aim } from '../src/spots';

const aimAt = (distanceDeg: number, turnDeg = distanceDeg, tiltDeg = 0): Aim => ({
  target: { id: 0, headingDeg: 0, pitchDeg: 0 },
  distanceDeg,
  turnDeg,
  tiltDeg,
});

/** A frame that passes every rule: the baseline each test changes one thing in. */
function input(overrides: Partial<GuidanceInput> = {}): GuidanceInput {
  return {
    frame: { sharpness: 50, texture: 0.2, clipped: 0 },
    sensorsAvailable: true,
    rotationRateDps: 2,
    msSinceLastShot: 5000,
    aim: aimAt(2),
    spotsDone: 0,
    recommendedSpots: 4,
    ...overrides,
  };
}

describe('decide', () => {
  it('shoots when the reticle is on a dot, steady and sharp', () => {
    expect(decide(input())).toEqual({ shoot: true, message: 'guide.shooting', arrow: null });
  });

  it('asks to aim at the nearest dot, with an arrow', () => {
    expect(decide(input({ aim: aimAt(30, 30, 5) }))).toEqual({ shoot: false, message: 'guide.aimDot', arrow: 'right' });
  });

  it('shoots right at the edge of the alignment radius', () => {
    expect(decide(input({ aim: aimAt(GUIDANCE.alignRadiusDeg) })).shoot).toBe(true);
    expect(decide(input({ aim: aimAt(GUIDANCE.alignRadiusDeg + 0.1) })).shoot).toBe(false);
  });

  it('waits while the phone is turning fast', () => {
    expect(decide(input({ rotationRateDps: 40 }))).toMatchObject({ shoot: false, message: 'guide.holdStill' });
  });

  it('waits for a frame above the sharpness floor', () => {
    const d = decide(input({ frame: { sharpness: 0.2, texture: 0.2, clipped: 0 } }));
    expect(d).toMatchObject({ shoot: false, message: 'guide.waitSharp' });
  });

  it('respects the minimum interval between shots', () => {
    expect(decide(input({ msSinceLastShot: GUIDANCE.minIntervalMs - 1 })).shoot).toBe(false);
  });

  it('still shoots on glare or blank walls, with a hint', () => {
    expect(decide(input({ frame: { sharpness: 50, texture: 0.2, clipped: 0.5 } }))).toMatchObject({
      shoot: true,
      message: 'guide.glare',
    });
    expect(decide(input({ frame: { sharpness: 50, texture: 0.01, clipped: 0 } }))).toMatchObject({
      shoot: true,
      message: 'guide.lowTexture',
    });
  });

  it('asks to move to another place when the current one is complete', () => {
    expect(decide(input({ aim: null, spotsDone: 1 }))).toMatchObject({ shoot: false, message: 'guide.spotDone' });
  });

  it('declares the room complete after the recommended number of places', () => {
    expect(decide(input({ aim: null, spotsDone: 3 })).message).toBe('guide.roomDone');
  });

  it('falls back to the manual shutter without orientation sensors', () => {
    expect(decide(input({ sensorsAvailable: false }))).toMatchObject({ shoot: false, message: 'guide.noSensors' });
  });
});

describe('arrowTowards', () => {
  it.each([
    [30, 5, 'right'],
    [-30, 5, 'left'],
    [5, 30, 'up'],
    [5, -30, 'down'],
  ] as const)('turn %i, tilt %i -> %s', (turnDeg, tiltDeg, expected) => {
    expect(arrowTowards({ turnDeg, tiltDeg })).toBe(expected);
  });
});

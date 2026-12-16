import { describe, expect, it } from 'vitest';
import { decidePath, facingError, PATH_GUIDANCE, type PathInput } from '../src/path';

const base: PathInput = {
  frame: { sharpness: 50, texture: 0.2, clipped: 0 },
  sensorsAvailable: true,
  rotationRateDps: 2,
  msSinceLastShot: 5000,
  shotsInPass: 3,
  minShotsInPass: 10,
  isLastPass: false,
  stepsSinceLast: 1,
  turnSinceLastDeg: 0,
  facingErrorDeg: null,
};
const decide = (patch: Partial<PathInput>) => decidePath({ ...base, ...patch });

describe('facingError', () => {
  it('is the signed turn to the required direction', () => {
    expect(facingError(10, 0, 0)).toBe(-10);
    expect(facingError(350, 0, 35)).toBe(45);
    expect(facingError(0, 350, 0)).toBe(-10);
  });
});

describe('decidePath', () => {
  it('shoots after a step when steady and sharp', () => {
    expect(decide({})).toEqual({ shoot: true, message: 'guide.shooting', arrow: null });
  });

  it('shoots the first photo of a pass without moving', () => {
    expect(decide({ shotsInPass: 0, stepsSinceLast: 0 }).shoot).toBe(true);
  });

  it('asks for a step when the user has not moved', () => {
    expect(decide({ stepsSinceLast: 0 })).toMatchObject({ shoot: false, message: 'guide.takeStep' });
  });

  it('counts a turn as movement (landings, winders)', () => {
    expect(decide({ stepsSinceLast: 0, turnSinceLastDeg: -PATH_GUIDANCE.turnAsMoveDeg }).shoot).toBe(true);
  });

  it('says the pass is enough once the minimum is reached', () => {
    expect(decide({ stepsSinceLast: 0, shotsInPass: 10 }).message).toBe('guide.passEnough');
    expect(decide({ stepsSinceLast: 0, shotsInPass: 10, isLastPass: true }).message).toBe('guide.pathDone');
  });

  it('turns the user back to the facade', () => {
    expect(decide({ facingErrorDeg: 40 })).toEqual({ shoot: false, message: 'guide.faceFacade', arrow: 'right' });
    expect(decide({ facingErrorDeg: -40 }).arrow).toBe('left');
    expect(decide({ facingErrorDeg: 15 }).shoot).toBe(true);
  });

  it('waits while rotating fast or blurry', () => {
    expect(decide({ rotationRateDps: 40 }).message).toBe('guide.holdStill');
    expect(decide({ frame: { ...base.frame, sharpness: 0.1 } }).message).toBe('guide.waitSharp');
  });

  it('respects the minimum interval between shots', () => {
    expect(decide({ msSinceLastShot: PATH_GUIDANCE.minIntervalMs - 1 }).shoot).toBe(false);
  });

  it('falls back to manual shots without sensors', () => {
    expect(decide({ sensorsAvailable: false }).message).toBe('guide.noSensors');
  });
});

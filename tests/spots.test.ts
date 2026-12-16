import { describe, expect, it } from 'vitest';
import { ALIGN_RADIUS_DEG, angularDistance, buildTargets, DEFAULT_ROWS, Spot } from '../src/spots';

describe('angularDistance', () => {
  it.each([
    [0, 0, 0, 0, 0],
    [0, 0, 90, 0, 90],
    [350, 0, 10, 0, 20],
    [0, 0, 0, 45, 45],
    [0, 90, 180, 90, 0], // both straight up: heading is irrelevant
  ])('(%i,%i) to (%i,%i) = %i°', (h1, p1, h2, p2, expected) => {
    expect(angularDistance(h1, p1, h2, p2)).toBeCloseTo(expected, 6);
  });
});

describe('buildTargets', () => {
  const targets = buildTargets(100);

  it('creates one dot per row slot', () => {
    expect(targets).toHaveLength(DEFAULT_ROWS.reduce((n, r) => n + r.count, 0));
  });

  it('puts the first horizon dot straight ahead', () => {
    const horizon = targets.filter((t) => t.pitchDeg === 0);
    expect(horizon[0].headingDeg).toBe(100);
    expect(horizon[1].headingDeg).toBe(136);
  });

  it('keeps headings in 0..360', () => {
    for (const t of buildTargets(350)) {
      expect(t.headingDeg).toBeGreaterThanOrEqual(0);
      expect(t.headingDeg).toBeLessThan(360);
    }
  });
});

describe('Spot', () => {
  it('marks the dot the camera points at and ignores shots far from any dot', () => {
    const spot = new Spot(0, 0);
    expect(spot.markShot(3, 1)?.headingDeg).toBe(0);
    expect(spot.markShot(18, 0)).toBeNull(); // between two horizon dots
    expect(spot.doneCount).toBe(1);
  });

  it('does not count the same dot twice', () => {
    const spot = new Spot(0, 0);
    spot.markShot(0, 0);
    spot.markShot(1, 0);
    expect(spot.doneCount).toBe(1);
  });

  it('guides to the nearest pending dot with signed offsets', () => {
    const spot = new Spot(0, 0);
    spot.markShot(0, 0);
    const aim = spot.nearestPending(10, 0)!;
    expect(aim.target.headingDeg).toBe(36);
    expect(aim.turnDeg).toBe(26);
    expect(aim.tiltDeg).toBe(0);
  });

  it('is complete when every dot is shot', () => {
    const spot = new Spot(0, 0);
    for (const t of spot.targets) spot.markShot(t.headingDeg, t.pitchDeg, ALIGN_RADIUS_DEG);
    expect(spot.complete).toBe(true);
    expect(spot.progress()).toBe(1);
    expect(spot.nearestPending(0, 0)).toBeNull();
  });
});

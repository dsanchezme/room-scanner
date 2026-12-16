import { describe, expect, it } from 'vitest';
import { angleDiff, cameraDirection, signedTurn, StepDetector } from '../src/sensors';

describe('angle helpers', () => {
  it.each([
    [10, 350, 20],
    [0, 180, 180],
    [90, 90, 0],
    [-30, 30, 60],
  ])('angleDiff(%i, %i) = %i', (a, b, expected) => expect(angleDiff(a, b)).toBe(expected));

  it.each([
    [350, 10, 20],
    [10, 350, -20],
    [0, 180, 180],
    [90, 0, -90],
  ])('signedTurn(%i, %i) = %i', (from, to, expected) => expect(signedTurn(from, to)).toBe(expected));
});

describe('cameraDirection', () => {
  const dir = (a: number, b: number, g: number) => {
    const d = cameraDirection(a, b, g);
    return { h: Math.round(d.headingDeg) % 360, p: Math.round(d.pitchDeg) + 0 };
  };

  it('upright phone facing the reference north looks level, at heading 0', () => {
    expect(dir(0, 90, 0)).toEqual({ h: 0, p: 0 });
  });

  it('turning the phone left (alpha +90) faces west', () => {
    expect(dir(90, 90, 0)).toEqual({ h: 270, p: 0 });
  });

  it('tilting the top backwards looks up; forwards looks down', () => {
    expect(dir(0, 135, 0)).toEqual({ h: 0, p: 45 });
    expect(dir(0, 45, 0)).toEqual({ h: 0, p: -45 });
  });

  it('phone flat on a table points the camera straight down', () => {
    expect(dir(0, 0, 0).p).toBe(-90);
  });

  it('stays consistent near the upright gimbal singularity', () => {
    // Same physical direction expressed with a different alpha/gamma split.
    const a = cameraDirection(30, 90, 0);
    const b = cameraDirection(0, 90, 30);
    expect(a.headingDeg).toBeCloseTo(b.headingDeg, 5);
    expect(a.pitchDeg).toBeCloseTo(b.pitchDeg, 5);
  });
});

describe('StepDetector', () => {
  it('counts one step per acceleration peak', () => {
    const d = new StepDetector();
    let t = 0;
    for (let step = 0; step < 3; step++) {
      for (const m of [9.8, 9.8, 12.5, 9.8, 8.5, 9.8]) d.push(m, (t += 100));
    }
    expect(d.steps).toBe(3);
  });

  it('ignores a phone held still', () => {
    const d = new StepDetector();
    for (let t = 0; t < 5000; t += 50) d.push(9.81 + (Math.random() - 0.5) * 0.2, t);
    expect(d.steps).toBe(0);
  });

  it('does not count peaks closer than the minimum interval', () => {
    const d = new StepDetector(1.2, 300);
    d.push(12.5, 0);
    d.push(8, 50);
    d.push(12.5, 100);
    expect(d.steps).toBe(1);
  });
});

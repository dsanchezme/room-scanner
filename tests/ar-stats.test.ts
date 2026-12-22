import { describe, expect, it } from 'vitest';
import { ArStats, arVerdict, MARKS_ASKED, testStep, WALK_SECONDS, type ArSample } from '../src/ar-stats';

/** 10 s at 30 fps walking a 0.5 m circle, with `lost` frames lost and an optional jump. */
function walk(lost: (i: number) => boolean = () => false, jumpAt = -1): ArStats {
  const stats = new ArStats();
  for (let i = 0; i <= 300; i++) {
    const a = (i / 300) * 2 * Math.PI;
    const jump = jumpAt >= 0 && i >= jumpAt ? 0.2 : 0;
    const sample: ArSample = {
      time: (i * 1000) / 30,
      position: lost(i) ? null : [0.5 * Math.cos(a) + jump, 1.4, 0.5 * Math.sin(a)],
      emulated: false,
    };
    stats.add(sample);
  }
  return stats;
}

describe('ArStats', () => {
  it('measures frame rate, tracking and the path walked', () => {
    const s = walk().summary();
    expect(s.seconds).toBeCloseTo(10, 5);
    expect(s.fps).toBeCloseTo(30, 5);
    expect(s.trackedShare).toBe(1);
    expect(s.startSeconds).toBe(0);
    expect(s.losses).toBe(0);
    expect(s.pathMeters).toBeCloseTo(Math.PI, 2);
    expect(s.largestJumpMeters).toBe(0);
  });

  it('counts lost and guessed frames, and each loss once', () => {
    const s = walk((i) => (i >= 100 && i < 130) || (i >= 200 && i < 210)).summary();
    expect(s.trackedShare).toBeCloseTo(261 / 301, 5);
    expect(s.losses).toBe(2);
    const guessed = new ArStats();
    guessed.add({ time: 0, position: [0, 0, 0], emulated: true });
    guessed.add({ time: 33, position: [0, 0, 0], emulated: true });
    expect(guessed.summary().trackedShare).toBe(0);
  });

  it('reports the wait before the first fix apart from the tracking', () => {
    const s = walk((i) => i < 90).summary();
    expect(s.startSeconds).toBeCloseTo(3, 5);
    expect(s.trackedShare).toBe(1);
    expect(s.losses).toBe(0);
    expect(arVerdict(s, { width: 1920, height: 1080 })).toBe('good');
    const never = walk(() => true).summary();
    expect(never.startSeconds).toBeNull();
    expect(never.trackedShare).toBe(0);
  });

  it('reports a sudden jump apart from the path', () => {
    const s = walk(undefined, 150).summary();
    expect(s.largestJumpMeters).toBeCloseTo(0.2, 1);
    expect(s.pathMeters).toBeCloseTo(Math.PI, 1);
  });
});

describe('arVerdict', () => {
  const good = walk().summary();
  it('is good with steady tracking and a big camera picture', () => {
    expect(arVerdict(good, { width: 1920, height: 1080 })).toBe('good');
  });
  it('says when the picture is too small or not given', () => {
    expect(arVerdict(good, { width: 640, height: 480 })).toBe('smallImage');
    expect(arVerdict(good, null)).toBe('smallImage');
  });
  it('says when tracking does not hold', () => {
    expect(arVerdict(walk((i) => i % 5 === 0).summary(), { width: 1920, height: 1080 })).toBe('poorTracking');
    expect(arVerdict(walk(undefined, 150).summary(), { width: 1920, height: 1080 })).toBe('poorTracking');
    expect(arVerdict(new ArStats().summary(), { width: 1920, height: 1080 })).toBe('poorTracking');
  });
});

describe('testStep', () => {
  const at = (seconds: number, startSeconds: number | null = 2) => ({ seconds, startSeconds });

  it('asks to get located, then counts the walk down', () => {
    expect(testStep(at(1, null), null).key).toBe('arTest.step.locate');
    const walk = testStep(at(7), null);
    expect(walk.key).toBe('arTest.step.walk');
    expect(walk.values).toEqual({ left: WALK_SECONDS - 5 });
    expect(walk.canMark).toBe(false);
  });

  it('says the test is done after the walk when there is no depth', () => {
    const done = testStep(at(2 + WALK_SECONDS), null);
    expect(done.key).toBe('arTest.step.done');
    expect(done.canMark).toBe(false);
  });

  it('with depth, asks for marks farther and farther from the wall, then to finish', () => {
    const after = at(2 + WALK_SECONDS + 5);
    expect(testStep(at(10), { marks: 0, marking: false }).canMark).toBe(false);
    expect(testStep(after, { marks: 0, marking: false })).toMatchObject({ key: 'arTest.step.mark', canMark: true });
    expect(testStep(after, { marks: 0, marking: true }).key).toBe('arTest.step.marking');
    expect(testStep(after, { marks: 1, marking: false })).toMatchObject({
      key: 'arTest.step.markNext',
      values: { n: 1, meters: 2 },
    });
    expect(testStep(after, { marks: MARKS_ASKED, marking: false }).key).toBe('arTest.step.marksDone');
  });
});

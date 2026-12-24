import { describe, expect, it } from 'vitest';
import { phoneProgress, phoneRuns } from '../src/phone-run';
import { PcRunTracker } from '../src/pc-queue';

describe('phoneProgress', () => {
  it('runs from 0 to 1 through the steps in order', () => {
    expect(phoneProgress('segment', 0)).toBe(0);
    expect(phoneProgress('segment', 1)).toBe(phoneProgress('mapper', 0));
    expect(phoneProgress('mapper', 1)).toBe(phoneProgress('shape', 0));
    expect(phoneProgress('shape', 1)).toBe(phoneProgress('texture', 0));
    expect(phoneProgress('texture', 1)).toBe(phoneProgress('analyze', 0));
    expect(phoneProgress('analyze', 1)).toBe(1);
    expect(phoneProgress('mapper', 2)).toBe(phoneProgress('mapper', 1));
    expect(phoneProgress('mapper', -1)).toBe(phoneProgress('mapper', 0));
  });

  it('runs from 0 to 1 through the steps of a room in order', () => {
    const steps = ['features', 'detect', 'triangulate', 'walls', 'texture', 'openings', 'analyze'] as const;
    expect(phoneProgress(steps[0], 0, true)).toBe(0);
    for (let k = 1; k < steps.length; k++) {
      expect(phoneProgress(steps[k - 1], 1, true)).toBe(phoneProgress(steps[k], 0, true));
    }
    expect(phoneProgress('analyze', 1, true)).toBe(1);
  });

  it('finds the corners first when asked, then runs through the rest', () => {
    expect(phoneProgress('corners', 0, true, true)).toBe(0);
    expect(phoneProgress('corners', 1, true, true)).toBeCloseTo(phoneProgress('features', 0, true, true), 12);
    expect(phoneProgress('analyze', 1, true, true)).toBe(1);
  });
});

describe('phone runs', () => {
  it('show the overall progress as given, unlike PC runs', () => {
    const id = 'object-progress';
    expect(phoneRuns.begin(id, 'Sample chair')).toBe(true);
    expect(phoneRuns.begin(id, 'Sample chair')).toBe(false); // one run per object at a time
    phoneRuns.update(id, 'process', 0.4, 'segment');
    expect(phoneRuns.get(id)).toMatchObject({ phase: 'process', progress: 0.4, enginePhase: 'segment' });
    phoneRuns.fail(id, 'objectNotFound');
    expect(phoneRuns.get(id)).toMatchObject({ phase: 'failed', error: 'objectNotFound' });

    const pc = new PcRunTracker();
    pc.begin(id, 'Sample chair');
    pc.update(id, 'process', 0.4);
    expect(pc.get(id)!.progress).toBeCloseTo(0.1 + 0.85 * 0.4);
  });
});

describe('forgetting a run', () => {
  it('forgets a failed run but never one still going', () => {
    const runs = new PcRunTracker();
    runs.begin('a', 'A');
    runs.forget('a');
    expect(runs.get('a')).toBeDefined();
    runs.fail('a', 'boom');
    runs.forget('a');
    expect(runs.get('a')).toBeUndefined();
  });
});

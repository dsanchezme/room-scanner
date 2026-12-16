import { describe, expect, it, vi } from 'vitest';
import { isActive, percentOf, UploadTracker, type UploadReporter, type UploadState } from '../src/uploads';

/** A run that waits for the test to report progress and to finish it. */
function controlledRun() {
  let report!: UploadReporter;
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const run = (r: UploadReporter) => {
    report = r;
    return new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
  };
  return {
    run,
    progress: (sent: number, total: number) => report.progress(sent, total),
    finish: () => resolve(),
    fail: (error: unknown = new Error('offline')) => reject(error),
  };
}

describe('percentOf', () => {
  it.each([
    [0, 100, 0],
    [41.9, 100, 41],
    [99.9, 100, 99],
    [100, 100, 100],
    [150, 100, 100],
    [0, 0, 0],
    [5, 0, 100],
  ])('percentOf(%d, %d) = %d', (sent, total, expected) => expect(percentOf(sent, total)).toBe(expected));
});

describe('UploadTracker', () => {
  it('goes from preparing to uploading to done, telling listeners each step', async () => {
    const tracker = new UploadTracker();
    const seen: UploadState[] = [];
    tracker.subscribe((s) => seen.push(s));
    const job = controlledRun();

    const result = tracker.start('r1', 'Office', job.run);
    expect(tracker.get('r1')).toEqual({ roomId: 'r1', name: 'Office', phase: 'preparing', percent: 0 });
    job.progress(42, 100);
    expect(tracker.get('r1')?.percent).toBe(42);
    job.finish();

    await expect(result).resolves.toBe(true);
    expect(seen.map((s) => [s.phase, s.percent])).toEqual([
      ['preparing', 0],
      ['uploading', 42],
      ['done', 100],
    ]);
    expect(tracker.active()).toEqual([]);
  });

  it('keeps the state after the screen that started it is gone (no view involved)', async () => {
    const tracker = new UploadTracker();
    const job = controlledRun();
    void tracker.start('r1', 'Office', job.run);
    job.progress(10, 100);
    // A screen that opens later reads the live state instead of a fresh button.
    expect(isActive(tracker.get('r1'))).toBe(true);
    expect(tracker.active().map((s) => s.roomId)).toEqual(['r1']);
  });

  it('refuses a second upload of the same space while one runs', async () => {
    const tracker = new UploadTracker();
    const job = controlledRun();
    const second = vi.fn(() => Promise.resolve());
    void tracker.start('r1', 'Office', job.run);

    expect(tracker.start('r1', 'Office', second)).toBe(false);
    expect(second).not.toHaveBeenCalled();
    job.finish();
    await tracker.whenIdle();
    // Once it ended, the space can be uploaded again.
    await expect(tracker.start('r1', 'Office', second)).resolves.toBe(true);
  });

  it('runs uploads of different spaces side by side', () => {
    const tracker = new UploadTracker();
    void tracker.start('r1', 'Office', controlledRun().run);
    void tracker.start('r2', 'Kitchen', controlledRun().run);
    expect(tracker.active().map((s) => s.name)).toEqual(['Office', 'Kitchen']);
  });

  it('turns an error into the failed phase without throwing', async () => {
    const tracker = new UploadTracker();
    const job = controlledRun();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = tracker.start('r1', 'Office', job.run);
    job.progress(30, 100);
    job.fail();

    await expect(result).resolves.toBe(false);
    expect(tracker.get('r1')).toMatchObject({ phase: 'failed', percent: 30 });
    expect(tracker.active()).toEqual([]);
  });

  it('skips listener calls when the percentage did not change', () => {
    const tracker = new UploadTracker();
    const listener = vi.fn();
    tracker.subscribe(listener);
    const job = controlledRun();
    void tracker.start('r1', 'Office', job.run);
    job.progress(10, 1000);
    job.progress(15, 1000);
    expect(listener).toHaveBeenCalledTimes(2); // preparing, uploading 1 %
  });

  it('ignores progress reported after the upload ended', async () => {
    const tracker = new UploadTracker();
    const job = controlledRun();
    const result = tracker.start('r1', 'Office', job.run);
    job.finish();
    await result;
    job.progress(1, 100);
    expect(tracker.get('r1')?.phase).toBe('done');
  });

  it('stops calling a listener after unsubscribing', () => {
    const tracker = new UploadTracker();
    const listener = vi.fn();
    const stop = tracker.subscribe(listener);
    stop();
    void tracker.start('r1', 'Office', controlledRun().run);
    expect(listener).not.toHaveBeenCalled();
  });

  it('whenIdle resolves at once with nothing running, else when the last upload ends', async () => {
    const tracker = new UploadTracker();
    await expect(tracker.whenIdle()).resolves.toBeUndefined();

    const a = controlledRun();
    const b = controlledRun();
    void tracker.start('r1', 'Office', a.run);
    void tracker.start('r2', 'Kitchen', b.run);
    const idle = vi.fn();
    void tracker.whenIdle().then(idle);

    a.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(idle).not.toHaveBeenCalled();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    b.fail();
    await tracker.whenIdle();
    await Promise.resolve();
    expect(idle).toHaveBeenCalled();
  });
});

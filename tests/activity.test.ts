import { describe, expect, it } from 'vitest';
import { activityRoute, backgroundActivity, type ActivitySources } from '../src/activity';
import type { PcRun } from '../src/pc-queue';
import type { UploadState } from '../src/uploads';

const run = (roomId: string, phase: PcRun['phase'] = 'process'): PcRun => ({
  roomId,
  name: `Sample ${roomId}`,
  phase,
  progress: 0.4,
  enginePhase: null,
  error: null,
});
const upload = (roomId: string, phase: UploadState['phase'] = 'uploading'): UploadState => ({
  roomId,
  name: `Sample ${roomId}`,
  phase,
  percent: 42,
});
const none: ActivitySources = { uploads: [], phoneRuns: [], pcRuns: [], syncing: false };

describe('backgroundActivity', () => {
  it('shows nothing when nothing runs', () => {
    expect(backgroundActivity(none, { name: 'projects' })).toEqual([]);
  });

  it('lists processing first, then uploads, then syncing', () => {
    const sources: ActivitySources = {
      uploads: [upload('a')],
      phoneRuns: [run('b')],
      pcRuns: [run('c')],
      syncing: true,
    };
    expect(backgroundActivity(sources, { name: 'projects' }).map((a) => a.kind)).toEqual([
      'phone',
      'pc',
      'upload',
      'sync',
    ]);
  });

  it('leaves out work that has ended', () => {
    const sources: ActivitySources = {
      ...none,
      uploads: [upload('a', 'done'), upload('b', 'failed')],
      phoneRuns: [run('c', 'done')],
      pcRuns: [run('d', 'failed')],
    };
    expect(backgroundActivity(sources, { name: 'objects' })).toEqual([]);
  });

  it("leaves out a space's work on its own Process screen, which shows it in place", () => {
    const sources: ActivitySources = { ...none, uploads: [upload('a'), upload('b')], phoneRuns: [run('a')] };
    const shown = backgroundActivity(sources, { name: 'process', id: 'a' });
    expect(shown).toEqual([{ kind: 'upload', upload: upload('b') }]);
  });

  it('leaves out PC runs on the PC screen and syncing in Settings', () => {
    expect(backgroundActivity({ ...none, pcRuns: [run('a')] }, { name: 'pc' })).toEqual([]);
    expect(backgroundActivity({ ...none, syncing: true }, { name: 'settings' })).toEqual([]);
  });

  it('shows nothing during capture, which is full screen', () => {
    const sources: ActivitySources = { uploads: [upload('a')], phoneRuns: [run('b')], pcRuns: [], syncing: true };
    expect(backgroundActivity(sources, { name: 'capture', id: 'x' })).toEqual([]);
  });
});

describe('activityRoute', () => {
  it('leads to the screen that shows the work in full', () => {
    expect(activityRoute({ kind: 'phone', run: run('a') })).toEqual({ name: 'process', id: 'a' });
    expect(activityRoute({ kind: 'upload', upload: upload('b') })).toEqual({ name: 'process', id: 'b' });
    expect(activityRoute({ kind: 'pc', run: run('c') })).toEqual({ name: 'pc' });
    expect(activityRoute({ kind: 'sync' })).toEqual({ name: 'settings' });
  });
});

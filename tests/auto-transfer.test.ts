import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  newestCapture,
  parsePending,
  watchCaptures,
  withCapture,
  withoutSaved,
  type WatchSource,
} from '../src/auto-transfer';
import type { DriveCapture } from '../src/drive';

const capture = (id: string, minute: number): DriveCapture => ({
  id,
  name: `${id}.zip`,
  roomId: `room-${id}`,
  parents: [],
  modifiedTime: `2026-01-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
  size: 10,
});

afterEach(() => vi.restoreAllMocks());

describe('captures waiting to be saved', () => {
  it('reads the kept list and ignores a damaged one', () => {
    expect(parsePending('{"a":5,"b":"x"}')).toEqual({ a: 5 });
    for (const bad of [null, 'nope', '[1]', 'null', '3']) expect(parsePending(bad)).toEqual({});
  });

  it('adds a capture only when it ended with new photos', () => {
    const none = {};
    expect(withCapture(none, 'a', undefined, undefined)).toBe(none);
    expect(withCapture(none, 'a', 5, 5)).toBe(none);
    expect(withCapture(none, 'a', undefined, 5)).toEqual({ a: 5 });
    expect(withCapture({ a: 5, b: 1 }, 'a', 5, 9)).toEqual({ a: 9, b: 1 });
  });

  it('keeps waiting a capture that got more photos while it uploaded', () => {
    expect(withoutSaved({ a: 5, b: 1 }, 'a', 5)).toEqual({ b: 1 });
    expect(withoutSaved({ a: 9 }, 'a', 5)).toEqual({ a: 9 });
  });
});

describe('newestCapture', () => {
  it('takes the newest one after the last taken', () => {
    const all = [capture('a', 1), capture('c', 3), capture('b', 2)];
    expect(newestCapture(all, null)?.id).toBe('c');
    expect(newestCapture(all, capture('b', 2).modifiedTime)?.id).toBe('c');
    expect(newestCapture(all, capture('c', 3).modifiedTime)).toBeNull();
    expect(newestCapture([], null)).toBeNull();
  });
});

describe('watchCaptures', () => {
  /** A Drive whose listing changes on each look; the watch stops after the last one. */
  function drive(looks: (DriveCapture[] | Error)[]) {
    let look = 0;
    const source: WatchSource = {
      ready: () => true,
      list: async () => {
        const found = looks[look++];
        if (found instanceof Error) throw found;
        return found;
      },
      download: async (id) => new Blob([id]),
      pause: async () => undefined,
    };
    return { source, wanted: () => look < looks.length };
  }

  it('takes each new capture once, and a new upload of the same one again', async () => {
    const { source, wanted } = drive([
      [capture('a', 1)],
      [capture('a', 1)],
      [capture('a', 1), capture('b', 2)],
      [capture('a', 5), capture('b', 2)],
      [],
    ]);
    const received: string[] = [];
    const phases: string[] = [];
    const end = await watchCaptures(source, null, {
      wanted,
      tell: (s) => phases.push(s.phase),
      receive: async (c, archive) =>
        void received.push(`${c.id}@${c.modifiedTime.slice(14, 16)}:${await archive.text()}`),
    });
    expect(received).toEqual(['a@01:a', 'b@02:b', 'a@05:a']);
    expect(phases.slice(0, 3)).toEqual(['looking', 'downloading', 'waiting']);
    expect(end).toEqual({ after: capture('a', 5).modifiedTime, reason: 'stopped' });
  });

  it('tries again after losing the network, also in the middle of a download', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { source, wanted } = drive([new Error('offline'), [capture('a', 1)], [capture('a', 1)], []]);
    const download = vi.fn(source.download).mockRejectedValueOnce(new Error('cut'));
    const received: string[] = [];
    const phases: string[] = [];
    await watchCaptures({ ...source, download }, null, {
      wanted,
      tell: (s) => phases.push(s.phase),
      receive: async (c) => void received.push(c.id),
    });
    expect(received).toEqual(['a']);
    expect(phases.filter((p) => p === 'offline')).toHaveLength(2);
  });

  it("stops when Google's permission runs out, and goes on from the last capture", async () => {
    let looks = 0;
    const end = await watchCaptures(
      {
        ready: () => looks < 1,
        list: async () => (looks++, [capture('a', 1)]),
        download: async () => new Blob(),
        pause: async () => undefined,
      },
      null,
      { wanted: () => true, tell: () => undefined, receive: async () => undefined },
    );
    expect(end).toEqual({ after: capture('a', 1).modifiedTime, reason: 'expired' });
  });

  it('does not hand over a capture when the user stopped during the download', async () => {
    let on = true;
    const receive = vi.fn(async () => undefined);
    await watchCaptures(
      {
        ready: () => true,
        list: async () => [capture('a', 1)],
        download: async () => ((on = false), new Blob()),
        pause: async () => undefined,
      },
      null,
      { wanted: () => on, tell: () => undefined, receive },
    );
    expect(receive).not.toHaveBeenCalled();
  });
});

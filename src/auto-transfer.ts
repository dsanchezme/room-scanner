import type { DriveCapture } from './drive';

/**
 * Captures that travel from the phone to the PC by themselves, through the user's own Drive.
 * Pure: storage, Google and the screens are in `views/auto-save.ts` (the phone's side) and
 * `views/multi-view-test.ts` (the PC's).
 *
 * The phone keeps a list of captures still to save. One is added when a capture ends with new
 * photos and leaves only when its upload succeeds, so closing the app, losing the network or a
 * Google permission that ran out only delays it. The PC looks in Drive every little while and
 * takes the newest capture that arrived since the last one it took.
 */

/** Space id → when the newest photo to save was taken (epoch ms). */
export type PendingSaves = Readonly<Record<string, number>>;

/** Reads the kept list; anything damaged counts as empty. */
export function parsePending(text: string | null): PendingSaves {
  try {
    const data: unknown = JSON.parse(text ?? '{}');
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(data).filter(([, at]) => typeof at === 'number'));
  } catch {
    return {};
  }
}

/** Adds a capture if it ended with photos newer than those it had when it started. */
export function withCapture(
  pending: PendingSaves,
  roomId: string,
  before: number | undefined,
  after: number | undefined,
): PendingSaves {
  return after == null || after === before ? pending : { ...pending, [roomId]: after };
}

/** Takes out a saved capture, unless it got newer photos (another `stamp`) while it uploaded. */
export function withoutSaved(pending: PendingSaves, roomId: string, stamp: number | undefined): PendingSaves {
  if (pending[roomId] !== stamp) return pending;
  return Object.fromEntries(Object.entries(pending).filter(([id]) => id !== roomId));
}

/** The newest capture saved after `after` (RFC 3339 from Drive); any when null. */
export function newestCapture(captures: readonly DriveCapture[], after: string | null): DriveCapture | null {
  return captures
    .filter((c) => after === null || c.modifiedTime > after)
    .reduce<DriveCapture | null>((best, c) => (best && best.modifiedTime >= c.modifiedTime ? best : c), null);
}

/** What the watch does right now, for the screen to say. */
export type WatchState = { phase: 'looking' | 'waiting' | 'offline' } | { phase: 'downloading'; capture: DriveCapture };

export interface WatchSource {
  /** Google's permission is still good, so Drive can be asked without a popup. */
  ready(): boolean;
  list(): Promise<DriveCapture[]>;
  download(id: string): Promise<Blob>;
  /** Waits before looking again. */
  pause(): Promise<void>;
}

export interface WatchHandlers {
  /** False once the user left the screen or stopped the watch. */
  wanted(): boolean;
  tell(state: WatchState): void;
  /** Uses a capture; the watch goes on when it resolves. */
  receive(capture: DriveCapture, archive: Blob): Promise<void>;
}

/**
 * Takes each new capture as it reaches Drive until it is no longer wanted or Google's permission
 * runs out. Returns why it stopped and the last capture's time, to go on from there. When several
 * arrive together only the newest is taken. A failed look or download is tried again.
 */
export async function watchCaptures(
  source: WatchSource,
  after: string | null,
  { wanted, tell, receive }: WatchHandlers,
): Promise<{ after: string | null; reason: 'stopped' | 'expired' }> {
  tell({ phase: 'looking' });
  while (wanted()) {
    if (!source.ready()) return { after, reason: 'expired' };
    let taken: { capture: DriveCapture; archive: Blob } | null = null;
    try {
      const capture = newestCapture(await source.list(), after);
      if (!wanted()) break;
      if (capture) {
        tell({ phase: 'downloading', capture });
        taken = { capture, archive: await source.download(capture.id) };
        after = capture.modifiedTime;
      } else tell({ phase: 'waiting' });
    } catch (error) {
      console.error('Looking for captures in Drive failed', error);
      if (wanted()) tell({ phase: 'offline' });
    }
    if (!wanted()) break;
    if (taken) await receive(taken.capture, taken.archive);
    else await source.pause();
  }
  return { after, reason: 'stopped' };
}

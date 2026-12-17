import { isRunActive, type PcRun } from './pc-queue';
import type { Route } from './router';
import { isActive, type UploadState } from './uploads';

/**
 * Work that runs in the background, outside the screen that started it: Drive uploads,
 * processing on this phone or on this PC, and syncing with other devices. The page-wide status
 * bar (`views/upload-status.ts`) shows it so the user always knows something is still running.
 * Pure: which activities to show, in which order, and where each one leads.
 */

export type Activity =
  | { kind: 'phone'; run: PcRun }
  | { kind: 'pc'; run: PcRun }
  | { kind: 'upload'; upload: UploadState }
  | { kind: 'sync' };

export interface ActivitySources {
  uploads: readonly UploadState[];
  phoneRuns: readonly PcRun[];
  pcRuns: readonly PcRun[];
  /** A sync is running (and has been for long enough to be worth showing). */
  syncing: boolean;
}

/**
 * What the status bar shows on `route`, most important first: processing (the longest work),
 * then uploads, then syncing. Work the current screen already shows in place is left out, and
 * capture (full screen) shows nothing.
 */
export function backgroundActivity(sources: ActivitySources, route: Route): Activity[] {
  if (route.name === 'capture') return [];
  const shownHere = (roomId: string) => route.name === 'process' && route.id === roomId;
  const list: Activity[] = [];
  for (const run of sources.phoneRuns) {
    if (isRunActive(run) && !shownHere(run.roomId)) list.push({ kind: 'phone', run });
  }
  for (const run of sources.pcRuns) {
    if (isRunActive(run) && !shownHere(run.roomId) && route.name !== 'pc') list.push({ kind: 'pc', run });
  }
  for (const upload of sources.uploads) {
    if (isActive(upload) && !shownHere(upload.roomId)) list.push({ kind: 'upload', upload });
  }
  if (sources.syncing && route.name !== 'settings') list.push({ kind: 'sync' });
  return list;
}

/** The screen where an activity is shown in full: the space's Process screen, PC or Settings. */
export function activityRoute(activity: Activity): Route {
  switch (activity.kind) {
    case 'phone':
      return { name: 'process', id: activity.run.roomId };
    case 'pc':
      return { name: 'pc' };
    case 'upload':
      return { name: 'process', id: activity.upload.roomId };
    case 'sync':
      return { name: 'settings' };
  }
}

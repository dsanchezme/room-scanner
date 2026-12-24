import { getProject, listAllRooms, listProjects, markDriveSaved, type Room } from '../db';
import { buildRoomZip } from '../export';
import { DriveClient, type DriveProject } from '../drive';
import { getAccessToken } from '../google-auth';
import { t, tn } from '../i18n';
import { escapeHtml } from '../html';
import { href, parseRoute } from '../router';
import { spinner, toast } from '../ui';
import { driveFolderOf } from './common';
import { uploads, type UploadState } from '../uploads';
import { phoneRuns } from '../phone-run';
import { pcRuns } from '../pc-queue';
import { activityRoute, backgroundActivity, type Activity } from '../activity';
import { pendingUpload } from './pending-saves';
import { subscribeSync } from './sync-runner';

/**
 * The page-wide side of background work: starting a Drive upload, the status bar that follows
 * the user across screens while anything runs (uploads, processing, a long sync), the toast when
 * an upload ends, and keeping the phone awake while it runs.
 */

/**
 * Packs a space and saves it to Drive in the background. Returns false if an upload of this
 * space is already running. Call `getAccessToken()` first, from the click: Google's consent
 * popup needs the user's gesture.
 */
export function startDriveUpload(room: Room): Promise<boolean> | false {
  return uploads.start(room.id, room.name, async (report) => {
    const saved = pendingUpload(room.id);
    await organizeDrive().catch((error) => console.error('Organizing Drive failed', error));
    const folder = driveFolderOf(room, await getProject(room.projectId));
    const file = await buildRoomZip(room);
    await new DriveClient(getAccessToken).saveCapture(file, room.id, folder, ({ sentBytes, totalBytes }) =>
      report.progress(sentBytes, totalBytes),
    );
    await markDriveSaved(room.id);
    saved();
  });
}

/**
 * Moves zips saved by older versions (all in one folder) into their project folders. Runs
 * before every upload and right after connecting Google; it only lists files when nothing is
 * left to move. Toasts how many it moved, if any. Needs a token already (no popup).
 */
export async function organizeDrive(): Promise<number> {
  const [projects, rooms] = await Promise.all([listProjects(), listAllRooms()]);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const projectOfRoom = new Map<string, DriveProject>();
  for (const room of rooms) {
    projectOfRoom.set(room.id, driveFolderOf(room, byId.get(room.projectId)));
  }
  const moved = await new DriveClient(getAccessToken).organizeCaptures((roomId) => projectOfRoom.get(roomId));
  localStorage.setItem(ORGANIZED_KEY, '1');
  if (moved) toast(tn('drive.organized', moved));
  return moved;
}

const ORGANIZED_KEY = 'room-scanner.driveOrganized';

/** Whether this phone has not yet run the move to project folders (Settings offers it once). */
export function needsDriveOrganizing() {
  return localStorage.getItem(ORGANIZED_KEY) !== '1';
}

/** Status text for an upload: "Uploading "Office" to Drive… 42 %". */
export function uploadLabel(state: UploadState): string {
  return state.phase === 'preparing'
    ? t('upload.preparing', { name: state.name })
    : t('upload.progress', { name: state.name, percent: state.percent });
}

/** Status text for any background activity, as the status bar shows it. */
export function activityLabel(activity: Activity): string {
  switch (activity.kind) {
    case 'upload':
      return uploadLabel(activity.upload);
    case 'phone':
    case 'pc':
      return t(`activity.${activity.kind}`, {
        name: activity.run.name,
        percent: Math.floor(activity.run.progress * 100),
      });
    case 'sync':
      return t('sync.running');
  }
}

/** A sync shorter than this is not shown in the bar, so the quick ones do not flash it. */
const SYNC_SHOWN_AFTER_MS = 1_000;

/**
 * Mounts the status bar that follows the user across screens while something runs in the
 * background (uploads, processing on this phone or PC, a long sync), the end-of-upload toasts,
 * the close warning and the wake lock.
 */
export function mountUploadStatus() {
  const bar = document.createElement('a');
  bar.className = 'upload-status';
  bar.setAttribute('role', 'status');
  bar.hidden = true;
  document.body.append(bar);

  let syncShown = false;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;

  const render = () => {
    const shown = backgroundActivity(
      { uploads: uploads.active(), phoneRuns: phoneRuns.active(), pcRuns: pcRuns.active(), syncing: syncShown },
      parseRoute(location.hash),
    );
    bar.hidden = !shown.length;
    bar.setAttribute('aria-busy', String(shown.length > 0));
    document.body.classList.toggle('uploading', shown.length > 0);
    if (!shown.length) return;
    const [first] = shown;
    const more = shown.length > 1 ? ` · ${t('activity.more', { count: shown.length - 1 })}` : '';
    bar.href = href(activityRoute(first));
    bar.innerHTML = `${spinner()}<span>${escapeHtml(activityLabel(first) + more)}</span>`;
  };

  subscribeSync(({ phase }) => {
    clearTimeout(syncTimer);
    if (phase === 'syncing') {
      syncTimer = setTimeout(() => {
        syncShown = true;
        render();
      }, SYNC_SHOWN_AFTER_MS);
      return;
    }
    if (syncShown) {
      syncShown = false;
      render();
    }
  });
  phoneRuns.subscribe(render);
  pcRuns.subscribe(render);
  uploads.subscribe((state) => {
    render();
    if (state.phase === 'done') toast(t('upload.done', { name: state.name }));
    if (state.phase === 'failed') toast(t('upload.failed', { name: state.name }), true);
    void syncWakeLock();
  });
  phoneRuns.subscribe(() => void syncWakeLock());
  addEventListener('hashchange', render);
  addEventListener('visibilitychange', () => void syncWakeLock());
  // Closing or reloading the app would cut the upload or the processing on this phone: ask first.
  addEventListener('beforeunload', (e) => {
    if (busy()) e.preventDefault();
  });
}

/** Work that stops if the phone sleeps or the app closes: uploads and processing on the phone. */
const busy = () => uploads.active().length > 0 || phoneRuns.active().length > 0;

let wakeLock: WakeLockSentinel | null = null;
let requesting = false;

/**
 * Keeps the screen on while an upload or processing on the phone runs, so the phone does not sleep and suspend the page.
 * The browser drops the lock when the app is hidden, so it is taken again on return.
 */
async function syncWakeLock() {
  const wanted = busy() && document.visibilityState === 'visible';
  if (wanted && !wakeLock && !requesting && 'wakeLock' in navigator) {
    requesting = true;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } catch {
      // Not allowed (e.g. battery saver): the upload still runs while the screen is on.
    } finally {
      requesting = false;
    }
    if (!busy()) void syncWakeLock(); // the work ended meanwhile
  } else if (!wanted && wakeLock) {
    const lock = wakeLock;
    wakeLock = null;
    await lock.release().catch(() => undefined);
  }
}

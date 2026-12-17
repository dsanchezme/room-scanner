import { getProject, listAllRooms, listProjects, markDriveSaved, type Room } from '../db';
import { buildRoomZip } from '../export';
import { DriveClient, type DriveProject } from '../drive';
import { getAccessToken } from '../google-auth';
import { t, tn } from '../i18n';
import { escapeHtml } from '../html';
import { href, parseRoute } from '../router';
import { toast } from '../ui';
import { driveFolderOf } from './common';
import { uploads, type UploadState } from '../uploads';
import { phoneRuns } from '../phone-run';

/**
 * The page-wide side of Drive uploads: starting one, the status bar that follows the user
 * across screens, the toast when it ends, and keeping the phone awake while it runs.
 */

/**
 * Packs a space and saves it to Drive in the background. Returns false if an upload of this
 * space is already running. Call `getAccessToken()` first, from the click: Google's consent
 * popup needs the user's gesture.
 */
export function startDriveUpload(room: Room): Promise<boolean> | false {
  return uploads.start(room.id, room.name, async (report) => {
    await organizeDrive().catch((error) => console.error('Organizing Drive failed', error));
    const folder = driveFolderOf(room, await getProject(room.projectId));
    const file = await buildRoomZip(room);
    await new DriveClient(getAccessToken).saveCapture(file, room.id, folder, ({ sentBytes, totalBytes }) =>
      report.progress(sentBytes, totalBytes),
    );
    await markDriveSaved(room.id);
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

/** Mounts the status bar, the end-of-upload toasts, the close warning and the wake lock. */
export function mountUploadStatus() {
  const bar = document.createElement('a');
  bar.className = 'upload-status';
  bar.setAttribute('role', 'status');
  bar.hidden = true;
  document.body.append(bar);

  const render = () => {
    const route = parseRoute(location.hash);
    // The Process screen of the space shows its own progress; capture is full screen.
    const shown = uploads
      .active()
      .filter((s) => route.name !== 'capture' && !(route.name === 'process' && route.id === s.roomId));
    bar.hidden = !shown.length;
    document.body.classList.toggle('uploading', shown.length > 0);
    if (!shown.length) return;
    const first = shown[0];
    bar.href = href({ name: 'process', id: first.roomId });
    bar.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(uploadLabel(first))}</span>`;
  };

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

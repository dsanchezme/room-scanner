import { withCapture, withoutSaved } from '../auto-transfer';
import { getRoom, listShots } from '../db';
import { getAccessToken, hasToken, isGoogleConfigured, onToken, wantsGoogle } from '../google-auth';
import { t } from '../i18n';
import { toast } from '../ui';
import { uploads } from '../uploads';
import { clearPending, keepPending, readPending } from './pending-saves';
import { startDriveUpload } from './upload-status';

/**
 * Saves each capture to the user's Drive when it ends, if they turned it on in Settings (off by
 * default: photos leave the phone only when asked). Rules in `auto-transfer.ts`.
 */

const ON_KEY = 'room-scanner.autoSave';

export const autoSaveOn = () => isGoogleConfigured() && wantsGoogle() && localStorage.getItem(ON_KEY) === '1';

export function setAutoSave(on: boolean) {
  localStorage.setItem(ON_KEY, on ? '1' : '0');
  if (!on) clearPending();
}

const newestPhoto = async (roomId: string) => (await listShots(roomId)).at(-1)?.takenAt;

/**
 * Call when a capture screen opens; call what it returns when the capture ends, from the user's
 * tap: if Google's permission ran out, its popup needs that tap.
 */
export async function autoSaveAfterCapture(roomId: string): Promise<() => Promise<void>> {
  if (!autoSaveOn()) return async () => {};
  const before = await newestPhoto(roomId);
  return async () => {
    const had = readPending();
    const pending = withCapture(had, roomId, before, await newestPhoto(roomId));
    if (pending === had) return; // no new photos
    keepPending(pending);
    if (!hasToken() && !(await askGoogle())) {
      toast(t('autoSave.waiting'));
      return;
    }
    await savePending();
  };
}

/** Renews Google's permission if the tap is recent enough for its popup. */
async function askGoogle(): Promise<boolean> {
  if (navigator.userActivation && !navigator.userActivation.isActive) return false;
  try {
    await getAccessToken();
    return true;
  } catch (error) {
    console.error('Google sign-in failed', error);
    return false;
  }
}

let saving: Promise<void> | null = null;

/** Uploads what is waiting, one at a time. What fails stays for the next time Google or the network is back. */
function savePending(): Promise<void> {
  saving ??= (async () => {
    const tried = new Set<string>();
    for (;;) {
      if (!autoSaveOn() || !hasToken()) return;
      const pending = readPending();
      const id = Object.keys(pending).find((key) => !tried.has(`${key}@${pending[key]}`));
      if (!id) return;
      tried.add(`${id}@${pending[id]}`);
      const room = await getRoom(id);
      if (!room) {
        keepPending(withoutSaved(readPending(), id, pending[id])); // deleted meanwhile
        continue;
      }
      // One the user started by hand covers these photos only if it began after them: wait, then look again.
      const upload = startDriveUpload(room);
      if (upload) await upload;
      else {
        await uploads.whenIdle();
        tried.delete(`${id}@${pending[id]}`);
      }
    }
  })().finally(() => (saving = null));
  return saving;
}

/** Call once when the app starts: what was left waiting goes when Google or the network is back. */
export function startAutoSave() {
  const resume = () => void savePending();
  onToken(resume);
  addEventListener('online', resume);
}

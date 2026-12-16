import { applySyncPlan, onLocalChange, readLocalState } from '../db';
import { DriveClient } from '../drive';
import { getAccessToken, hasToken, isGoogleConfigured, onToken, wantsGoogle } from '../google-auth';
import { LibraryVersionError, syncOnce, type SyncOutcome } from '../sync';

/**
 * Keeps this device's projects and spaces in step with the user's other devices, through the
 * library file in their Drive (rules in `sync.ts`). Runs in the page, not in a screen: it syncs
 * when Google is connected, a little after every local change, every few minutes while the app
 * is visible, and when the app comes back to the foreground. Its state is here for screens to show.
 */

const LAST_SYNC_KEY = 'room-scanner.lastSync';
/** Wait this long after a change, so a burst of edits (typing measurements) makes one sync. */
const CHANGE_DELAY_MS = 3_000;
/** How often to look for changes made on other devices while the app is open. */
const INTERVAL_MS = 2 * 60 * 1000;

export type SyncPhase = 'idle' | 'syncing' | 'failed';
/** Why the last sync failed: Drive could not be reached, or another device has a newer app. */
export type SyncError = 'drive' | 'newerApp';

export interface SyncState {
  phase: SyncPhase;
  error?: SyncError;
  /** When this device last finished a sync (epoch ms), if ever. */
  lastSyncedAt?: number;
}

type Listener = (state: SyncState, outcome?: SyncOutcome) => void;

const listeners = new Set<Listener>();
let state: SyncState = { phase: 'idle', lastSyncedAt: Number(localStorage.getItem(LAST_SYNC_KEY)) || undefined };
let running: Promise<void> | null = null;
let again = false;

export const syncState = () => state;

/** Calls `listener` on every change of the sync state. Returns a function that stops it. */
export function subscribeSync(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function set(next: SyncState, outcome?: SyncOutcome) {
  state = next;
  listeners.forEach((listener) => listener(state, outcome));
}

/** Google is connected and a token is ready, so a sync can run now without any popup. */
export function canSyncQuietly() {
  return isGoogleConfigured() && wantsGoogle() && hasToken();
}

async function round() {
  set({ ...state, phase: 'syncing', error: undefined });
  try {
    const drive = new DriveClient(getAccessToken);
    const outcome = await syncOnce({ read: readLocalState, apply: applySyncPlan }, drive);
    const now = Date.now();
    localStorage.setItem(LAST_SYNC_KEY, String(now));
    set({ phase: 'idle', lastSyncedAt: now }, outcome);
  } catch (error) {
    console.error('Project sync failed', error);
    set({ ...state, phase: 'failed', error: error instanceof LibraryVersionError ? 'newerApp' : 'drive' });
  }
}

/**
 * Syncs now. If a sync is already running, another round runs right after it, so changes made
 * meanwhile are not left behind. Never throws: the outcome is in `syncState()`. Call it from a
 * click when no token may be ready, since getting one can open Google's popup.
 */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await round();
    } while (again);
  })().finally(() => (running = null));
  return running;
}

/** Joins the sync that is running, or starts one: for a button that asks for "a sync now". */
export function ensureSync(): Promise<void> {
  return running ?? syncNow();
}

function syncIfQuiet() {
  if (canSyncQuietly()) void syncNow();
}

/** Starts syncing in the background. Call once, when the app starts. */
export function startAutoSync() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  onLocalChange(() => {
    clearTimeout(timer);
    timer = setTimeout(syncIfQuiet, CHANGE_DELAY_MS);
  });
  onToken(syncIfQuiet);
  setInterval(() => document.visibilityState === 'visible' && syncIfQuiet(), INTERVAL_MS);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncIfQuiet());
}

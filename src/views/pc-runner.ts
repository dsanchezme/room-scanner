import { saveModel, type Room, type StoredModel } from '../db';
import { DriveClient, type DriveCapture } from '../drive';
import { EngineClient, EngineError, type EngineHealth } from '../engine-client';
import { buildRoomZip } from '../export';
import { readGlb } from '../glb';
import { getAccessToken, hasToken, isGoogleConfigured, wantsGoogle } from '../google-auth';
import { t } from '../i18n';
import { resultFromGlbJson } from '../model-format';
import { captureKey, capturesToProcess, pcRuns } from '../pc-queue';
import { toast } from '../ui';

/**
 * Processing on this PC: sends captures to the local engine and stores what comes back. Runs in
 * the page, not in a screen, so it keeps going while the user looks at other screens; its state
 * lives in `pcRuns` (`pc-queue.ts`) for every screen to show.
 */

const KNOWN_KEY = 'room-scanner.engine-known';
const AUTO_KEY = 'room-scanner.pc-auto';
const FAILED_KEY = 'room-scanner.pc-failed';
/** How often automatic mode looks in Drive for new captures. */
const AUTO_INTERVAL_MS = 2 * 60 * 1000;

export const engine = new EngineClient();

/** The engine answered on this browser before: contacting it again shows no surprise prompt. */
export const engineKnown = () => localStorage.getItem(KNOWN_KEY) === '1';

/** Time to answer Chrome's permission prompt after clicking "Connect to the engine". */
export const CONNECT_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Asks the engine for its state; null if it is not running here (or the browser blocks it).
 * `timeoutMs` is longer when the user asked to connect (see `EngineClient.health`).
 */
export async function probeEngine(timeoutMs?: number): Promise<EngineHealth | null> {
  try {
    const health = await engine.health(timeoutMs);
    localStorage.setItem(KNOWN_KEY, '1');
    return health;
  } catch {
    return null;
  }
}

/** Chrome's permission for public sites to reach this computer, when the browser has one. */
export async function loopbackPermission(): Promise<PermissionState | 'unsupported'> {
  // Chrome 145+ names it `loopback-network` ("Apps on device"); 142-144 `local-network-access`.
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
      // Unknown in this browser: try the older name.
    }
  }
  return 'unsupported';
}

class RunError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function failureCode(error: unknown): string {
  if (error instanceof RunError) return error.code;
  if (error instanceof EngineError) return error.code || (error.status === 0 ? 'engineOffline' : 'internal');
  return 'drive';
}

/** Sends a capture to the engine, waits for it and stores the model on this device. */
async function processArchive(roomId: string, archive: Blob, source: StoredModel['source']): Promise<StoredModel> {
  pcRuns.update(roomId, 'send');
  const job = await engine.submit(archive);
  pcRuns.update(roomId, 'process', 0, job.phase);
  const final = await engine.waitFor(job.id, (j) => pcRuns.update(roomId, 'process', j.progress, j.phase));
  if (final.status !== 'done')
    throw new RunError(final.status === 'cancelled' ? 'cancelled' : (final.error ?? 'internal'));
  pcRuns.update(roomId, 'save');
  const glb = await engine.model(job.id);
  const { json } = readGlb(new Uint8Array(await glb.arrayBuffer()));
  const result = resultFromGlbJson(json, roomId, final.roomName);
  const model: StoredModel = { roomId, glb, result, objects: result.objects, receivedAt: Date.now(), source };
  await saveModel(model);
  return model;
}

async function track(roomId: string, name: string, work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    pcRuns.finish(roomId);
    toast(t('run.finished', { name }));
    return true;
  } catch (error) {
    console.error('Processing failed', error);
    pcRuns.fail(roomId, failureCode(error));
    return false;
  }
}

/** Processes a space captured on this device. False if it is already being processed. */
export function processLocal(room: Room): Promise<boolean> | false {
  if (!pcRuns.begin(room.id, room.name)) return false;
  return track(room.id, room.name, async () => {
    pcRuns.update(room.id, 'send');
    await processArchive(room.id, await buildRoomZip(room), 'engine');
  });
}

/**
 * Processes a capture saved in Drive (e.g. from the phone) and saves the model next to it in
 * Drive, so the phone can show it. Needs a Google token already.
 */
export function processDrive(capture: DriveCapture, name: string): Promise<boolean> | false {
  if (!pcRuns.begin(capture.roomId, name)) return false;
  return track(capture.roomId, name, async () => {
    const drive = new DriveClient(getAccessToken);
    const archive = await drive.download(capture.id);
    const model = await processArchive(capture.roomId, archive, 'drive');
    const file = new File([model.glb], `${capture.name.replace(/\.zip$/i, '')}.glb`, { type: 'model/gltf-binary' });
    model.driveFileId = await drive.saveModel(file, capture);
    await saveModel(model);
  }).then((ok) => {
    if (!ok) rememberFailure(capture);
    return ok;
  });
}

function failures(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(FAILED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

function rememberFailure(capture: DriveCapture) {
  const all = failures();
  all.add(captureKey(capture));
  localStorage.setItem(FAILED_KEY, JSON.stringify([...all].slice(-100)));
}

/** A manual retry clears the capture's failure so automatic mode may try it again too. */
export function forgetFailure(capture: DriveCapture) {
  const all = failures();
  all.delete(captureKey(capture));
  localStorage.setItem(FAILED_KEY, JSON.stringify([...all]));
}

export const autoEnabled = () => localStorage.getItem(AUTO_KEY) === '1';

export function setAuto(on: boolean) {
  localStorage.setItem(AUTO_KEY, on ? '1' : '0');
  if (on) void autoTick();
}

let autoTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * One look in Drive: processes the oldest capture without an up-to-date model. Only runs with a
 * valid Google token (no popups without a click) and when nothing else is being processed.
 */
export async function autoTick(): Promise<void> {
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(() => void autoTick(), AUTO_INTERVAL_MS);
  if (!autoEnabled() || !engineKnown() || !isGoogleConfigured() || !wantsGoogle() || !hasToken()) return;
  if (pcRuns.active().length) return;
  const health = await probeEngine();
  if (!health || health.google?.connected) return; // the engine does it by itself
  try {
    const drive = new DriveClient(getAccessToken);
    const [captures, models] = await Promise.all([drive.listCaptures(), drive.listModels()]);
    const next = capturesToProcess(captures, models, failures())[0];
    if (next) {
      const run = processDrive(next, next.name.replace(/^capture-|\.zip$/gi, ''));
      if (run) await run;
      void autoTick(); // look again right away: more may be waiting
    }
  } catch (error) {
    console.error('Automatic processing check failed', error);
  }
}

/** Starts automatic mode at app start on a PC where the user turned it on. */
export function startAutoMode() {
  if (autoEnabled() && engineKnown()) void autoTick();
}

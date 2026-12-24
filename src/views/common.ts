import { hasModel, lastSentAt, pendingRequiredCount, shotsPerSpot, type Project, type Room } from '../db';
import { kindOf } from '../kinds';
import { filledSteps, spaceStatus, type SpaceFacts, type SpaceStatus } from '../status';
import { getLocale, t, tn, type MessageKey } from '../i18n';
import type { PcRun } from '../pc-queue';
import type { DriveProject } from '../drive';
import { isObjectScan, OBJECT_LIBRARY_ID } from '../objects';
import type { Tab } from '../router';
import { stepBars } from '../ui';

/** Helpers shared by the screens. */

export const projectName = (p: Project) => p.name || t('project.unnamed');

/** Where the skirting board's height typed in a developer test is remembered on this phone. */
const SKIRTING_KEY = 'roomScanner.skirtingCm';

/**
 * A skirting board's height typed in centimeters, in meters: null when empty or not a height a
 * skirting has (above 0, up to 40 cm).
 */
export function skirtingMeters(typed: string): number | null {
  const cm = Number(typed);
  return cm > 0 && cm <= 40 ? cm / 100 : null;
}

/**
 * The skirting board's height last typed on this phone (centimeters, as typed; empty when none),
 * and keeping a new one: a house has the same skirting in most rooms, so it is typed once.
 */
export function rememberedSkirting(): string {
  try {
    return localStorage.getItem(SKIRTING_KEY) ?? '';
  } catch {
    return '';
  }
}

export function rememberSkirting(typed: string) {
  try {
    if (skirtingMeters(typed) === null) localStorage.removeItem(SKIRTING_KEY);
    else localStorage.setItem(SKIRTING_KEY, typed);
  } catch {
    // Not kept: it is only typed again.
  }
}

/** The tab a space's screens belong to: Objects for a scanned object, Projects otherwise. */
export const tabOfCapture = (room: Room): Tab => (isObjectScan(room) ? 'objects' : 'projects');

/**
 * The Drive folder a capture goes in: its project's, or "Objects" for the object library. Folders
 * are matched by this id, so the name is only what a new folder is called.
 */
export function driveFolderOf(room: Room, project: Project | undefined): DriveProject {
  if (room.projectId === OBJECT_LIBRARY_ID) return { id: OBJECT_LIBRARY_ID, name: t('objects.folder') };
  return { id: room.projectId, name: project ? projectName(project) : t('project.unnamed') };
}

/** Reads what the status rules need about a space (photo counts per place, no photos). */
export async function loadFacts(room: Room): Promise<SpaceFacts> {
  return {
    kind: kindOf(room),
    objectMode: room.objectMode,
    roomMode: room.roomMode,
    shotsPerSpot: await shotsPerSpot(room.id),
    pendingRequired: pendingRequiredCount(room),
    sentAt: lastSentAt(room),
    hasModel: await hasModel(room.id),
  };
}

export function formatDate(epochMs: number) {
  return new Date(epochMs).toLocaleDateString(getLocale(), { day: 'numeric', month: 'short' });
}

/** Day, month and time, for "last synced" and similar moments. */
export function formatDateTime(epochMs: number) {
  return new Date(epochMs).toLocaleString(getLocale(), {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const STATUS_TONE: Record<SpaceStatus, 'done' | 'active' | 'warn' | 'none'> = {
  new: 'none',
  capturing: 'active',
  measuring: 'warn',
  ready: 'active',
  sent: 'done',
  modeled: 'done',
};

/** One line of status for a space in a list: bars plus text. */
export function statusLine(status: SpaceStatus, facts: SpaceFacts): string {
  const text = status === 'measuring' ? tn('status.measuring', facts.pendingRequired) : t(`status.${status}` as const);
  const tone = STATUS_TONE[status];
  return `<span class="status status-${tone}">${stepBars(filledSteps(status), tone)}${text}</span>`;
}

export { spaceStatus };

/** One line about a processing run on this PC: its phase, engine step and percent, or why it failed. */
export function runText(run: PcRun): string {
  switch (run.phase) {
    case 'process':
      return t('run.process', {
        step: t(`phase.${run.enginePhase ?? 'prepare'}` as MessageKey),
        percent: Math.floor(run.progress * 100),
      });
    case 'failed':
      return t('run.failed', { reason: t(`error.${run.error ?? 'internal'}` as MessageKey) });
    default:
      return t(`run.${run.phase}` as MessageKey);
  }
}

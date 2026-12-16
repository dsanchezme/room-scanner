import { hasModel, lastSentAt, pendingRequiredCount, shotsPerSpot, type Project, type Room } from '../db';
import { kindOf } from '../kinds';
import { filledSteps, spaceStatus, type SpaceFacts, type SpaceStatus } from '../status';
import { getLocale, t, tn, type MessageKey } from '../i18n';
import type { PcRun } from '../pc-queue';
import { stepBars } from '../ui';

/** Helpers shared by the screens. */

export const projectName = (p: Project) => p.name || t('project.unnamed');

/** Reads what the status rules need about a space (photo counts per place, no photos). */
export async function loadFacts(room: Room): Promise<SpaceFacts> {
  return {
    kind: kindOf(room),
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

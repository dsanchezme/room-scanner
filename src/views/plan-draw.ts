import { saveRoom, type Room } from '../db';
import { ArSession } from '../ar-session';
import { toPlan } from '../floor-plan';
import { kindOf } from '../kinds';
import { t, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { icons, spinner } from '../ui';
import { showFailure } from './ar-capture';
import { traceRoom } from './plan-trace';

/**
 * Drawing a room's floor plan with AR tracking, on its own: an intro, then the tracing screen
 * (`plan-trace.ts`) over a full-screen AR session. The plan is saved once the outline is closed;
 * leaving earlier keeps the plan the space had. Device code, kept thin.
 */

export async function openPlanDraw(root: HTMLElement, room: Room, onExit: () => void) {
  const outdoor = kindOf(room) === 'outdoor';
  if (!(await showIntro(root, room, outdoor))) return onExit();

  root.innerHTML = `
    <div class="capture ar-capture">
      <div class="guide" role="status">${spinner()}<span class="msg">${t('arCapture.starting')}</span></div>
    </div>`;
  const captureEl = $(root, '.capture');
  let ar: ArSession;
  try {
    ar = await ArSession.start(captureEl);
  } catch (error) {
    console.error('Could not start the AR session', error);
    showFailure(root, (await ArSession.supported()) ? t('arCapture.failed') : t('arCapture.unsupported'), onExit);
    return;
  }
  $(root, '.guide').remove();

  const outcome = await traceRoom(captureEl, ar, {
    outdoor,
    skippable: false,
    doneLabel: 'plan.done',
    draftKey: room.id,
  });
  ar.end();
  const trace = outcome.action === 'skip' ? null : outcome.trace;
  if (!trace) return onExit();
  room.plan = toPlan(trace.corners, trace.heightM, trace.openings, Date.now(), trace.cornerHeightsM);
  await saveRoom(room);
  location.hash = href({ name: 'plan', id: room.id });
}

/** The screen before the camera: the steps, and a button whose tap opens the AR session. */
function showIntro(root: HTMLElement, room: Room, outdoor: boolean): Promise<boolean> {
  const steps = (outdoor ? [1, 2, 4] : [1, 2, 3, 4]).map((n, i) => [i + 1, n] as const);
  root.innerHTML = `<div class="coach">
      <div class="topbar"><button class="icon-button" data-act="close" aria-label="${t('common.close')}">${icons.close()}</button><span class="muted">${escapeHtml(room.name)}</span></div>
      <main class="content">
        <h1>${t('plan.intro.title')}</h1>
        <ol class="coach-steps">${steps
          .map(
            ([shown, n]) =>
              `<li><span class="step-marker">${shown}</span><span><strong>${t(`plan.intro.${n}` as MessageKey)}</strong><span class="muted">${t(`plan.intro.${n}.hint` as MessageKey)}</span></span></li>`,
          )
          .join('')}</ol>
      </main>
      <div class="bottom-action">
        <p class="muted center small">${t('plan.intro.tips')}</p>
        <button class="primary" data-act="start">${t('plan.intro.start')}</button>
      </div>
    </div>`;
  return new Promise((resolve) => {
    $(root, '[data-act=start]').addEventListener('click', () => resolve(true));
    $(root, '[data-act=close]').addEventListener('click', () => resolve(false));
  });
}

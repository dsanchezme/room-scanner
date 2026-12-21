import { ArSession } from '../ar-session';
import { getProject, listRooms, newRoom, saveRoom, uid, type Room } from '../db';
import { frameOf, placementIn, type SessionFrame } from '../floor-join';
import { toPlan } from '../floor-plan';
import { kindOf } from '../kinds';
import { t } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { icons, spinner, toast } from '../ui';
import { showFailure } from './ar-capture';
import { projectName } from './common';
import { traceRoom } from './plan-trace';

/**
 * Tracing a whole floor in one AR walk: the user picks the floor's rooms (or adds new ones), then
 * traces them one after another with the room tracing screen (`plan-trace.ts`) without closing
 * the camera. All of them are in the same AR session's space, so each room's plan is saved with
 * its place on the floor (`floor-join.ts`), the first room's frame being the floor's. Each room
 * is saved as soon as it is traced; closing the camera keeps the rooms done so far. Device code,
 * kept thin.
 */

export async function openFloorDraw(root: HTMLElement, projectId: string, floor: string, onExit: () => void) {
  const project = await getProject(projectId);
  if (!project) return onExit();
  const onFloor = (await listRooms(projectId))
    .filter((room) => room.floor.trim() === floor.trim() && kindOf(room) !== 'facade')
    .reverse();
  const picked = await pickRooms(root, projectId, floor, projectName(project), onFloor);
  if (!picked) return onExit();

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

  const walk = uid();
  let floorFrame: SessionFrame | null = null;
  for (const [i, room] of picked.entries()) {
    const last = i === picked.length - 1;
    const outcome = await traceRoom(captureEl, ar, {
      outdoor: kindOf(room) === 'outdoor',
      skippable: true,
      skipLabel: 'floorDraw.skipRoom',
      doneLabel: last ? 'floorDraw.finish' : 'floorDraw.next',
      draftKey: room.id,
      heading: t('floorDraw.heading', { n: i + 1, total: picked.length, name: room.name }),
    });
    const trace = outcome.action === 'skip' ? null : outcome.trace;
    if (trace) {
      // The first room traced sets the floor's frame; every other room is placed in it.
      const frame = frameOf(trace.corners);
      floorFrame ??= frame;
      room.plan = {
        ...toPlan(trace.corners, trace.heightM, trace.openings, Date.now(), trace.cornerHeightsM),
        placement: placementIn(floorFrame, frame, walk),
      };
      await saveRoom(room);
    }
    // Closing the camera ends the walk: the rooms still to trace are left out.
    if (outcome.action === 'exit') break;
  }
  ar.end();
  location.hash = href({ name: 'floor', id: projectId, floor });
}

/**
 * The screen before the camera: what to do, and which rooms of the floor to trace, in order. A
 * room not created yet can be added here. Resolves with the rooms picked, or null when closed.
 */
function pickRooms(
  root: HTMLElement,
  projectId: string,
  floor: string,
  project: string,
  rooms: Room[],
): Promise<Room[] | null> {
  const option = (room: Room) => `<label class="kind-option">
      <input type="checkbox" name="room" value="${escapeHtml(room.id)}" checked>
      <span><strong>${escapeHtml(room.name)}</strong></span>
    </label>`;
  root.innerHTML = `<div class="coach">
      <div class="topbar"><button class="icon-button" data-act="close" aria-label="${t('common.close')}">${icons.close()}</button><span class="muted">${escapeHtml(project)}</span></div>
      <main class="content">
        <h1>${escapeHtml(t('floorDraw.title', { floor }))}</h1>
        <p class="muted">${t('floorDraw.hint')}</p>
        <fieldset class="kinds"><legend>${t('floorDraw.pick')}</legend><div data-role="rooms">${rooms.map(option).join('')}</div></fieldset>
        <form class="inline-form" data-role="add">
          <label class="field grow">${t('floorDraw.newRoom')}<input name="name" required maxlength="60"></label>
          <button class="secondary">${icons.plus()}${t('floorDraw.add')}</button>
        </form>
      </main>
      <div class="bottom-action">
        <p class="muted center small">${t('floorDraw.tips')}</p>
        <button class="primary" data-act="start">${t('floorDraw.start')}</button>
      </div>
    </div>`;
  const list = $(root, '[data-role=rooms]');
  $<HTMLFormElement>(root, '[data-role=add]').addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const input = form.elements.namedItem('name') as HTMLInputElement;
    const name = input.value.trim();
    if (!name) return;
    // A room of this floor, walked with AR like the device it was created on.
    const room = newRoom(projectId, name, floor, 'room', Date.now(), 'ar');
    void saveRoom(room).then(() => {
      rooms.push(room);
      list.insertAdjacentHTML('beforeend', option(room));
      input.value = '';
    });
  });
  return new Promise((resolve) => {
    $(root, '[data-act=start]').addEventListener('click', () => {
      const ids = new Set(
        [...list.querySelectorAll<HTMLInputElement>('input[name=room]:checked')].map((input) => input.value),
      );
      const chosen = rooms.filter((room) => ids.has(room.id));
      if (!chosen.length) return toast(t('floorDraw.none'), true);
      resolve(chosen);
    });
    $(root, '[data-act=close]').addEventListener('click', () => resolve(null));
  });
}

import { getModel, listObjects, newObject, saveRoom, type Room } from '../db';
import { t, tn } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { frame, icons, openSheet, withBusy } from '../ui';
import { loadFacts, spaceStatus, statusLine } from './common';
import { matDownloads, wireMatDownloads } from './coach';
import { OBJECT_MODES } from '../kinds';
import { ArSession } from '../ar-session';
import { isDeveloper } from '../dev';

/**
 * Objects tab: the library of scanned objects (a table, a chair…). Objects belong to no project;
 * each one follows the same four steps as a space (capture around it, measure, process, view),
 * and once processed it can be placed in any processed space to see whether it fits.
 */

export async function showObjects(app: HTMLElement) {
  const objects = await listObjects();
  const rows = await Promise.all(
    objects.map(async (room) => {
      const facts = await loadFacts(room);
      const model = facts.hasModel ? await getModel(room.id) : undefined;
      return {
        room,
        line: statusLine(spaceStatus(facts), facts),
        size: model ? sizeText(model.result.dimensions) : '',
      };
    }),
  );

  app.innerHTML = frame(
    'objects',
    `<header class="page-head"><h1>${t('objects.title')}</h1><p class="muted">${
      objects.length ? escapeHtml(tn('objects.count', objects.length)) : ''
    }</p></header>
    <main class="content">
      ${
        objects.length
          ? rows.map(({ room, line, size }) => objectRow(room, line, size)).join('')
          : `<div class="soon">
              <span class="soon-icon">${icons.objects()}</span>
              <p>${t('objects.empty')}</p>
            </div>`
      }
    </main>
    <div class="bottom-action"><button class="primary" data-act="new">${icons.plus()}${t('objects.new')}</button></div>`,
  );
  $(app, '[data-act=new]').addEventListener('click', () => openNewObject());
}

/** "120 × 80 × 75 cm" when all three sizes are known, otherwise nothing. */
function sizeText(dims: Record<'length' | 'width' | 'height', { valueCm: number | null }>): string {
  const { length, width, height } = dims;
  if (length.valueCm == null || width.valueCm == null || height.valueCm == null) return '';
  return t('objects.size', { length: length.valueCm, width: width.valueCm, height: height.valueCm });
}

function objectRow(room: Room, line: string, size: string) {
  return `<a class="card row-card" href="${href({ name: 'space', id: room.id })}">
      <span class="badge badge-accent">${icons.cube()}</span>
      <span class="grow"><strong>${escapeHtml(room.name)}</strong>${
        size ? `<span class="muted small">${escapeHtml(size)}</span>` : ''
      }${line}</span>
      ${icons.chevron()}
    </a>`;
}

function openNewObject() {
  const { sheet } = openSheet(
    `<form class="sheet-form">
      <h2>${t('newObject.title')}</h2>
      <label class="field">${t('newObject.name')}<input name="name" required maxlength="60" placeholder="${t('newObject.placeholder')}"></label>
      <fieldset class="kinds">
        <legend>${t('newObject.mode')}</legend>
        <label class="kind-option" data-role="ar-option" hidden><input type="radio" name="mode" value="ar">
          <span><strong>${t('newObject.mode.ar')}</strong><span class="muted small">${t('newObject.mode.ar.hint')}</span></span></label>
        <details class="other-modes" open>
          <summary class="muted small" hidden>${t('newObject.otherModes')}</summary>
          <div class="other-modes-list">
          <label class="kind-option"><input type="radio" name="mode" value="mat" checked>
            <span><strong>${t('newObject.mode.mat')}</strong><span class="muted small">${t('newObject.mode.mat.hint')}</span></span></label>
          <label class="kind-option" data-role="orbit-option"><input type="radio" name="mode" value="orbit">
            <span><strong>${t('newObject.mode.orbit')}</strong><span class="muted small">${t('newObject.mode.orbit.hint')}</span></span></label>
          <label class="kind-option" data-role="hand-option" ${isDeveloper() ? '' : 'hidden'}><input type="radio" name="mode" value="hand">
            <span><strong>${t('newObject.mode.hand')}</strong><span class="muted small">${t('newObject.mode.hand.hint')}</span></span></label>
          </div>
        </details>
      </fieldset>
      <div class="mat-downloads">${matDownloads()}</div>
      <p class="muted small">${t('newObject.hint')}</p>
      <div class="actions">
        <button class="primary">${t('newObject.submit')}</button>
        <button type="button" class="ghost" data-act="cancel">${t('common.cancel')}</button>
      </div>
    </form>`,
    t('newObject.title'),
  );
  wireMatDownloads(sheet);
  // Where the browser has AR tracking (Android Chrome with ARCore) it is the only way offered: it
  // places every photo whatever the object looks like. The other ways (the scan mat for phones
  // without AR, the compass orbit, turning it in the hand) then show only to developers.
  void ArSession.supported().then((supported) => {
    const option = sheet.querySelector<HTMLElement>('[data-role=ar-option]');
    if (!supported || !option) return;
    option.hidden = false;
    option.querySelector('input')!.checked = true;
    const others = sheet.querySelector<HTMLDetailsElement>('.other-modes')!;
    others.open = false;
    others.querySelector('summary')!.hidden = false;
    if (!isDeveloper()) {
      others.hidden = true;
      sheet.querySelector<HTMLElement>('.mat-downloads')!.hidden = true;
    }
  });
  sheet.querySelector('form')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const data = new FormData(form);
    const mode = OBJECT_MODES.find((m) => m === data.get('mode')) ?? 'orbit';
    const object = newObject(String(data.get('name')), Date.now(), mode);
    await withBusy($<HTMLButtonElement>(form, 'button.primary'), t('common.saving'), () => saveRoom(object));
    location.hash = href({ name: 'space', id: object.id });
  });
}

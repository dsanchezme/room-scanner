import { getModel, listObjects, newObject, saveRoom, type Room } from '../db';
import { t, tn } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { frame, icons, openSheet, withBusy } from '../ui';
import { loadFacts, spaceStatus, statusLine } from './common';
import { matDownloads, wireMatDownloads } from './coach';
import { OBJECT_MODES, type ObjectMode } from '../kinds';
import { objectModesOffered, type ObjectModeOffer } from '../objects';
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

/** The ways of scanning offered, as radio choices; the folded ones under "Other ways". */
function modeChoices(offer: ObjectModeOffer): string {
  const choice = (mode: ObjectMode) =>
    `<label class="kind-option"><input type="radio" name="mode" value="${mode}" ${mode === offer.chosen ? 'checked' : ''}>
          <span><strong>${t(`newObject.mode.${mode}`)}</strong><span class="muted small">${t(`newObject.mode.${mode}.hint`)}</span></span></label>`;
  const folded = offer.folded.length
    ? `<details class="other-modes">
          <summary class="muted small">${t('newObject.otherModes')}</summary>
          <div class="other-modes-list">${offer.folded.map(choice).join('')}</div>
        </details>`
    : '';
  return `<legend>${t('newObject.mode')}</legend>${offer.shown.map(choice).join('')}${folded}`;
}

function openNewObject() {
  const { sheet } = openSheet(
    `<form class="sheet-form">
      <h2>${t('newObject.title')}</h2>
      <label class="field">${t('newObject.name')}<input name="name" required maxlength="60" placeholder="${t('newObject.placeholder')}"></label>
      <fieldset class="kinds">${modeChoices(objectModesOffered(false, isDeveloper()))}</fieldset>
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
  const form = $<HTMLFormElement>(sheet, 'form');
  const kinds = $(sheet, '.kinds');
  const downloads = $(sheet, '.mat-downloads');
  // The mat's sheets to print show only while the mat is the way chosen.
  const showDownloads = () => (downloads.hidden = new FormData(form).get('mode') !== 'mat');
  kinds.addEventListener('change', showDownloads);
  showDownloads();
  // Where the browser has AR tracking (Android Chrome with ARCore), AR comes first and the mat
  // stays for small objects (`objectModesOffered`).
  void ArSession.supported().then((supported) => {
    if (!supported || !sheet.isConnected) return;
    kinds.innerHTML = modeChoices(objectModesOffered(true, isDeveloper()));
    showDownloads();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const mode = OBJECT_MODES.find((m) => m === data.get('mode')) ?? 'orbit';
    const object = newObject(String(data.get('name')), Date.now(), mode);
    await withBusy($<HTMLButtonElement>(form, 'button.primary'), t('common.saving'), () => saveRoom(object));
    location.hash = href({ name: 'space', id: object.id });
  });
}

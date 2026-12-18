import { profileOf } from '../kinds';
import { deleteShots, getRoom, saveRoom, withObjectMode, type Room } from '../db';
import { buildRoomZip, shareOrDownload } from '../export';
import { getAccessToken, isGoogleConfigured } from '../google-auth';
import { t, tn, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href, parseRoute } from '../router';
import { frame, icons, loadingLine, openSheet, spinner, toast, topBar, withBusy } from '../ui';
import { ArSession } from '../ar-session';
import { formatDate, loadFacts, runText, tabOfCapture } from './common';
import { captureProgress } from '../status';
import { isActive, uploads, type UploadState } from '../uploads';
import { startDriveUpload } from './upload-status';
import { engineKnown, probeEngine, processLocal } from './pc-runner';
import { isRunActive, pcRuns, type PcRun } from '../pc-queue';
import { isObjectScan } from '../objects';
import { phoneRuns } from '../phone-run';
import { processOnPhone } from './phone-runner';

/**
 * Where to process a space or an object. A scanned object can be processed right here on the
 * phone (`phone-runner.ts`); for spaces that is planned, so it is shown but not selectable yet.
 * On a PC: the capture leaves the phone through Google Drive or a .zip.
 * A Drive upload runs in the background (`uploads.ts`): leaving this screen does not stop it,
 * and coming back shows its live progress.
 */

export async function showProcess(app: HTMLElement, id: string) {
  const room = await getRoom(id);
  if (!room) {
    location.hash = href({ name: 'projects' });
    return;
  }
  const facts = await loadFacts(room);
  const { shots } = captureProgress(facts, facts.shotsPerSpot);
  const required = room.measures.filter((m) => m.required);
  const measured = required.filter((m) => m.valueCm != null).length;
  const drive = isGoogleConfigured();
  const object = isObjectScan(room);
  // Objects, and rooms walked with AR tracking, can be processed on this phone.
  const walked = profileOf(room).pattern === 'walk';
  const onPhone = object || walked;

  app.innerHTML = frame(
    tabOfCapture(room),
    `${topBar({ back: { href: href({ name: 'space', id }), label: room.name } })}
    <header class="page-head"><h1>${t('process.title')}</h1>
      <p class="chips">
        <span class="chip chip-neutral">${tn('process.photos', shots)}</span>
        <span class="chip ${measured === required.length ? 'chip-measured' : 'chip-pending'}">${t('process.measures', { done: measured, total: required.length })}</span>
      </p>
    </header>
    <main class="content">
      ${shots ? '' : `<p class="empty">${t('process.noPhotos')}</p>`}
      ${profileOf(room).pattern === 'walk' ? `<p class="muted small">${t('process.room.ar.hint')}</p>` : ''}
      ${onPhone ? '<div data-role="this-phone"></div>' : ''}
      <div class="options" role="radiogroup" aria-label="${t('process.where')}">
        ${
          onPhone
            ? ''
            : `<div class="option" role="radio" aria-checked="false" aria-disabled="true">
          <span class="option-head">${icons.phone()}<strong class="grow">${t('process.phone')}</strong><span class="chip chip-neutral">${t('process.phone.needsAr')}</span></span>
          <span class="muted small">${t('process.phone.hint')}</span>
        </div>`
        }
        <div class="option selected" role="radio" aria-checked="true">
          <span class="option-head">${icons.pc()}<strong class="grow">${t('process.pc')}</strong><span class="radio-dot" aria-hidden="true"></span></span>
          <span class="muted small">${t('process.pc.hint')}</span>
        </div>
      </div>
      <div data-role="this-pc"></div>
      <h2 class="section-label">${t('process.howToPc')}</h2>
      ${drive ? driveCard(room, shots > 0) : ''}
      <div class="card send-card">
        <span class="grow"><strong>${t('process.zip')}</strong><span class="muted small">${t('process.zip.hint')}</span>${
          room.exportedAt
            ? `<span class="muted small">${escapeHtml(t('process.drive.last', { date: formatDate(room.exportedAt) }))}</span>`
            : ''
        }</span>
        <button class="${drive ? 'secondary' : 'primary'}" data-act="zip" ${shots ? '' : 'disabled'}>${t('process.zip.share')}</button>
      </div>
    </main>`,
  );

  if (onPhone) showThisPhone(app, room, shots > 0);
  void showThisPc(app, room, shots > 0);
  $<HTMLButtonElement>(app, '[data-act=zip]').addEventListener(
    'click',
    (e) => void exportZip(room, e.currentTarget as HTMLButtonElement),
  );
  const driveButton = app.querySelector<HTMLButtonElement>('[data-act=drive]');
  if (!driveButton) return;
  driveButton.addEventListener('click', () => void saveToDrive(room, driveButton));
  showUpload(driveButton, uploads.get(id));
  const stop = uploads.subscribe((state) => {
    if (state.roomId !== id) return;
    if (!driveButton.isConnected) return stop();
    showUpload(driveButton, state);
    // Show the new "Last copy" date once it is saved.
    if (state.phase === 'done') {
      stop();
      if (isCurrent(id)) void showProcess(app, id);
    }
  });
  addEventListener('hashchange', stop, { once: true });
}

const isCurrent = (id: string) => {
  const route = parseRoute(location.hash);
  return route.name === 'process' && route.id === id;
};

/** The Drive button mirrors the space's upload: progress while it runs, enabled otherwise. */
function showUpload(button: HTMLButtonElement, state: UploadState | undefined) {
  const running = isActive(state);
  button.disabled = running || button.dataset.enabled !== 'true';
  const text = !running
    ? t('drive.save')
    : state!.phase === 'preparing'
      ? t('process.preparing')
      : t('drive.saving', { percent: state!.percent });
  button.innerHTML = running ? `${spinner()}<span>${escapeHtml(text)}</span>` : escapeHtml(text);
  button.classList.toggle('busy', running);
  button.setAttribute('aria-busy', String(running));
}

function driveCard(room: Room, enabled: boolean) {
  const last = room.driveSavedAt
    ? `<span class="muted small">${escapeHtml(t('process.drive.last', { date: formatDate(room.driveSavedAt) }))}</span>`
    : '';
  return `<div class="card send-card">
      <span class="grow"><strong>${t('process.drive')}</strong><span class="muted small">${t('process.drive.hint')}</span>${last}</span>
      <button class="primary" data-act="drive" data-enabled="${enabled}" ${enabled ? '' : 'disabled'}>${t('drive.save')}</button>
    </div>`;
}

async function exportZip(room: Room, button: HTMLButtonElement) {
  try {
    const zip = await withBusy(button, t('process.preparing'), () => buildRoomZip(room));
    if (await shareOrDownload(zip)) {
      room.exportedAt = Date.now();
      await saveRoom(room);
    }
  } catch (error) {
    console.error('Export failed', error);
  }
}

/** Signs in if needed (the popup needs this click), then starts the background upload. */
async function saveToDrive(room: Room, button: HTMLButtonElement) {
  try {
    await withBusy(button, t('settings.drive.connecting'), getAccessToken);
  } catch (error) {
    console.error('Google sign-in failed', error);
    toast(t('drive.failed'), true);
    return;
  }
  button.disabled = true; // until the upload tracker takes over the button
  startDriveUpload(room); // progress and the outcome come through the tracker
}

/**
 * When the engine runs on this computer, the capture can be processed right here: no Drive, no
 * file to move. Only checked if the engine answered here before (no permission prompt on phones);
 * otherwise a link leads to the PC engine setup.
 */
async function showThisPc(app: HTMLElement, room: Room, hasPhotos: boolean) {
  const slot = app.querySelector<HTMLElement>('[data-role=this-pc]');
  if (!slot) return;
  const setupLink = `<a class="link-button" href="${href({ name: 'pc' })}">${t('process.thisPc.setup')}</a>`;
  if (!engineKnown()) {
    slot.innerHTML = setupLink;
    return;
  }
  slot.innerHTML = loadingLine(t('engine.checking'), 'muted');
  if (!(await probeEngine())) {
    slot.innerHTML = setupLink;
    return;
  }
  const render = (run: PcRun | undefined) => {
    const active = isRunActive(run);
    const status = run ? runText(run) : '';
    slot.innerHTML = `<div class="card send-card">
      <span class="grow"><strong>${t('process.thisPc')}</strong><span class="muted small">${t('process.thisPc.hint')}</span>
      ${status ? `<span class="small${active ? ' loading-line' : ''}" role="status">${active ? spinner() : ''}<span>${escapeHtml(status)}</span></span>` : ''}
      ${active ? `<progress max="1" value="${run!.progress}"></progress>` : ''}</span>
      ${
        run?.phase === 'done'
          ? `<a class="primary" href="${href({ name: 'view', id: room.id })}">${t('space.cta.view')}</a>`
          : `<button class="primary" data-act="this-pc" ${active || !hasPhotos ? 'disabled' : ''}>${t('process.thisPc.start')}</button>`
      }
    </div>`;
    slot.querySelector('[data-act=this-pc]')?.addEventListener('click', () => void processLocal(room));
  };
  render(pcRuns.get(room.id));
  const stop = pcRuns.subscribe((run) => {
    if (!slot.isConnected) return stop();
    if (run.roomId === room.id) render(run);
  });
}

/**
 * A scanned object, or a room walked with AR tracking, can be processed on this phone. The card
 * follows the run (`phoneRuns`), which keeps going if the user leaves this screen.
 */
function showThisPhone(app: HTMLElement, room: Room, hasPhotos: boolean) {
  const slot = app.querySelector<HTMLElement>('[data-role=this-phone]');
  if (!slot) return;
  // Objects turned in the hand are placed from their details, which needs some texture.
  const pattern = profileOf(room).pattern;
  const inHand = pattern === 'hand';
  const walked = pattern === 'walk';
  const hint: MessageKey = walked
    ? 'process.phone.room.hint'
    : pattern === 'mat'
      ? 'process.phone.mat.hint'
      : pattern === 'ar'
        ? 'process.phone.ar.hint'
        : 'process.phone.object.hint';
  const render = (run: PcRun | undefined) => {
    const active = isRunActive(run);
    const status = run ? runText(run) : '';
    slot.innerHTML = `<div class="card send-card">
      <span class="grow"><span class="option-head">${icons.phone()}<strong class="grow">${t('process.phone')}</strong></span>
      <span class="muted small">${t(hint)}</span>
      ${inHand ? `<span class="muted small">${t('process.phone.hand.hint')}</span>` : ''}
      <span class="muted small">${t(walked ? 'process.phone.room.keepOpen' : 'process.phone.firstTime')}</span>
      ${status ? `<span class="small${active ? ' loading-line' : ''}" role="status">${active ? spinner() : ''}<span>${escapeHtml(status)}</span></span>` : ''}
      ${active ? `<progress max="1" value="${run!.progress}"></progress>` : ''}</span>
      ${
        run?.phase === 'done'
          ? `<a class="primary" href="${href({ name: 'view', id: room.id })}">${t('space.cta.view')}</a>`
          : run?.phase === 'failed' && pattern !== 'ar' && !walked
            ? `<span class="actions"><button class="primary" data-act="rescan">${t('process.rescan')}</button>
               <button class="secondary" data-act="this-phone">${t('process.phone.retry')}</button></span>`
            : `<button class="primary" data-act="this-phone" ${active || !hasPhotos ? 'disabled' : ''}>${t('process.phone.start')}</button>`
      }
    </div>`;
    slot.querySelector('[data-act=this-phone]')?.addEventListener('click', () => void processOnPhone(room));
    slot.querySelector('[data-act=rescan]')?.addEventListener('click', () => void rescan(room));
  };
  render(phoneRuns.get(room.id));
  const stop = phoneRuns.subscribe((run) => {
    if (!slot.isConnected) return stop();
    if (run.roomId === room.id) render(run);
  });
}

/**
 * A way of capturing that failed for this object is not a dead end: it is scanned again the
 * surest way this phone has (AR tracking, else the scan mat), keeping its name and measurements.
 * The old photos are deleted, after the user agrees.
 */
async function rescan(room: Room) {
  const title = t('process.rescan.title');
  const { sheet, close } = openSheet(
    `<div class="sheet-form">
      <h2>${title}</h2>
      <p class="muted">${t('process.rescan.body')}</p>
      <div class="actions">
        <button class="primary" data-act="go">${t('process.rescan.go')}</button>
        <button class="secondary" data-act="cancel">${t('common.cancel')}</button>
      </div>
    </div>`,
    title,
  );
  const go = sheet.querySelector<HTMLButtonElement>('[data-act=go]')!;
  go.addEventListener(
    'click',
    () =>
      void withBusy(go, t('common.saving'), async () => {
        const mode = (await ArSession.supported()) ? 'ar' : 'mat';
        await deleteShots(room.id);
        await saveRoom(withObjectMode(room, mode));
        phoneRuns.forget(room.id);
        close();
        location.hash = href({ name: 'capture', id: room.id });
      }),
  );
}

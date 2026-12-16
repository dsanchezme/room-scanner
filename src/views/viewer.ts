import { deleteModel, getModel, getRoom, saveLayout, saveModel, type StoredModel } from '../db';
import { DriveClient } from '../drive';
import { boxName, newBox, placeBox, replaceBox, rotateBox, sizeCm } from '../furniture';
import { readGlb } from '../glb';
import { getAccessToken, isGoogleConfigured } from '../google-auth';
import { t, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { resultFromGlbJson, type ModelBox, type ModelResult } from '../model-format';
import { href } from '../router';
import { askText, bindMenu, dimensionChip, frame, icons, toast, topBar } from '../ui';
import type { ColorMode, RoomViewer, ViewMode } from '../viewer3d';

/**
 * The processed model of a space: its dimensions with their status, warnings, the 3D view and
 * the furniture list. When the model is not on this device yet (it was processed on the PC),
 * it offers to download it from Google Drive. three.js loads only when a model is shown.
 */

export async function showViewer(app: HTMLElement, id: string) {
  const [room, model] = await Promise.all([getRoom(id), getModel(id)]);
  const back = room
    ? { href: href({ name: 'space', id }), label: room.name }
    : { href: href({ name: 'pc' }), label: t('pc.title') };
  const name = room?.name ?? model?.result.roomName ?? t('viewer.title');

  if (!model) {
    app.innerHTML = frame(
      'projects',
      `${topBar({ back })}
      <header class="page-head"><h1>${escapeHtml(name)}</h1></header>
      <main class="content">
        <p class="empty">${t('viewer.none')}</p>
        ${isGoogleConfigured() ? `<button class="primary" data-act="drive">${icons.download()} ${t('viewer.fromDrive')}</button>` : ''}
        <p class="muted small" data-role="drive-status" role="status"></p>
      </main>`,
    );
    app.querySelector('[data-act=drive]')?.addEventListener('click', (e) => {
      void fetchFromDrive(app, id, e.currentTarget as HTMLButtonElement);
    });
    return;
  }

  const { result } = model;
  app.innerHTML = frame(
    'projects',
    `${topBar({ back, menu: true })}
    <header class="page-head"><h1>${escapeHtml(name)}</h1>
      <p class="chips">${(['length', 'width', 'height'] as const)
        .map((k) => `<span class="dim">${t(`dims.${k}`)} ${dimensionChip(result.dimensions[k])}</span>`)
        .join('')}</p>
    </header>
    <main class="content viewer-page">
      ${warnings(result)}
      <div class="viewer-tools">
        <div class="segmented" role="radiogroup" aria-label="${t('viewer.colors')}">
          <button role="radio" aria-checked="true" data-color="color">${t('viewer.colors')}</button>
          <button role="radio" aria-checked="false" data-color="flat">${t('viewer.flat')}</button>
        </div>
        <div class="segmented" role="radiogroup" aria-label="${t('viewer.mode3d')}">
          <button role="radio" aria-checked="true" data-view="3d">${t('viewer.mode3d')}</button>
          <button role="radio" aria-checked="false" data-view="plan">${t('viewer.modePlan')}</button>
        </div>
      </div>
      <div class="viewer-canvas" data-role="canvas"><p class="muted small viewer-loading">${t('viewer.loading')}</p></div>
      <p class="muted small">${t('viewer.hint')}</p>
      <section class="group">
        <h2 class="section-label">${t('viewer.furniture')}</h2>
        <ul class="furniture" data-role="furniture"></ul>
        <div class="actions-row">
          <button class="secondary" data-act="add">${icons.plus()} ${t('viewer.add')}</button>
          ${result.objects.length ? `<button class="ghost" data-act="reset">${t('viewer.reset')}</button>` : ''}
        </div>
      </section>
    </main>`,
  );

  bindMenu(app, [
    { label: t('viewer.download'), run: () => download(model) },
    {
      label: t('viewer.delete'),
      danger: true,
      run: async () => {
        await deleteModel(id);
        toast(t('viewer.deleted'));
        location.hash = back.href;
      },
    },
  ]);

  const canvas = $<HTMLElement>(app, '[data-role=canvas]');
  const { RoomViewer, webglSupported } = await import('../viewer3d');
  if (!webglSupported()) {
    canvas.innerHTML = `<p class="empty">${t('viewer.webgl')}</p>`;
    return;
  }
  canvas.innerHTML = '';
  let boxes: ModelBox[] = model.objects;
  let selected: string | null = null;
  const viewer: RoomViewer = new RoomViewer(canvas, {
    onSelect: (boxId) => {
      selected = boxId;
      refresh();
    },
    onDrag: (boxId, x, z) => {
      const box = boxes.find((b) => b.id === boxId);
      if (!box) return;
      boxes = replaceBox(boxes, placeBox(box, x, z, result.outline));
      viewer.setBoxes(boxes, selected);
    },
    onDragEnd: () => void persist(),
  });
  addEventListener('hashchange', () => viewer.dispose(), { once: true });

  const persist = async () => {
    await saveLayout(id, boxes);
    refresh();
  };
  const list = $<HTMLElement>(app, '[data-role=furniture]');
  const refresh = () => {
    viewer.setBoxes(boxes, selected);
    list.innerHTML = boxes.length
      ? boxes.map((box, i) => furnitureRow(box, i, box.id === selected)).join('')
      : `<li class="muted small">${t('viewer.furniture.empty')}</li>`;
  };
  list.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-box]');
    if (!row) return;
    const box = boxes.find((b) => b.id === row.dataset.box);
    if (!box) return;
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'rotate') boxes = replaceBox(boxes, rotateBox(box, result.outline));
    else if (act === 'remove') boxes = boxes.filter((b) => b.id !== box.id);
    else if (act === 'rename') {
      const label = await askText(t('viewer.boxName'), t('viewer.rename'), box.label);
      if (label === null) return;
      boxes = replaceBox(boxes, { ...box, label });
    } else {
      selected = selected === box.id ? null : box.id;
      return refresh();
    }
    await persist();
  });
  $(app, '[data-act=add]').addEventListener('click', async () => {
    const box = newBox(boxes, result.outline);
    boxes = [...boxes, box];
    selected = box.id;
    await persist();
  });
  app.querySelector('[data-act=reset]')?.addEventListener('click', async () => {
    boxes = result.objects;
    selected = null;
    await persist();
  });
  app.querySelectorAll<HTMLButtonElement>('[data-color]').forEach((button) =>
    button.addEventListener('click', () => {
      choose(app, 'data-color', button);
      viewer.setColorMode(button.dataset.color as ColorMode);
    }),
  );
  app.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) =>
    button.addEventListener('click', () => {
      choose(app, 'data-view', button);
      viewer.setViewMode(button.dataset.view as ViewMode);
    }),
  );

  try {
    await viewer.load(model.glb);
  } catch (error) {
    console.error('Could not load the model', error);
    canvas.innerHTML = `<p class="empty">${t('pc.openFile.failed')}</p>`;
    return;
  }
  refresh();
}

function choose(app: HTMLElement, attr: string, button: HTMLButtonElement) {
  app.querySelectorAll(`[${attr}]`).forEach((b) => b.setAttribute('aria-checked', String(b === button)));
}

function warnings(result: ModelResult): string {
  const texts = result.warnings.map((w) =>
    t(`model.warning.${w}` as MessageKey, {
      registered: result.stats.registered,
      photos: result.stats.photos,
      spread: Math.round((result.scale.spread ?? 0) * 100),
    }),
  );
  return texts.length ? `<ul class="warnings">${texts.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '';
}

function furnitureRow(box: ModelBox, index: number, selected: boolean): string {
  const size = sizeCm(box);
  const name = boxName(box, index, (n) => t('viewer.object', { n }));
  return `<li class="furniture-row${selected ? ' selected' : ''}" data-box="${escapeHtml(box.id)}">
    <button class="furniture-main" aria-expanded="${selected}">
      <span class="grow"><strong>${escapeHtml(name)}</strong>
      <span class="muted small">${escapeHtml(t('viewer.size', size))}</span></span>
      <span class="chip ${box.status === 'MEASURED' ? 'chip-measured' : 'chip-estimated'}">${t(box.status === 'MEASURED' ? 'chip.measured' : 'chip.estimated')}</span>
    </button>
    ${
      selected
        ? `<div class="furniture-actions">
      <button class="chip-button" data-act="rotate">${t('viewer.rotate')}</button>
      <button class="chip-button" data-act="rename">${t('viewer.rename')}</button>
      <button class="chip-button danger-text" data-act="remove">${t('viewer.remove')}</button>
    </div>`
        : ''
    }
  </li>`;
}

function download(model: StoredModel) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(model.glb);
  link.download = `${(model.result.roomName || 'model').replace(/[^\w-]+/g, '_')}.glb`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

/** Finds the space's model in Drive and keeps a copy on this device. Runs from a click. */
async function fetchFromDrive(app: HTMLElement, id: string, button: HTMLButtonElement) {
  const status = $<HTMLElement>(app, '[data-role=drive-status]');
  button.disabled = true;
  status.textContent = t('viewer.checkingDrive');
  try {
    await getAccessToken(); // consent popup: needs this click
    const drive = new DriveClient(getAccessToken);
    const found = await drive.findModel(id);
    if (!found) {
      status.textContent = t('viewer.notInDrive');
      button.disabled = false;
      return;
    }
    const glb = await drive.download(found.id);
    const { json } = readGlb(new Uint8Array(await glb.arrayBuffer()));
    const result = resultFromGlbJson(json, id, found.name);
    await saveModel({
      roomId: id,
      glb,
      result,
      objects: result.objects,
      receivedAt: Date.now(),
      source: 'drive',
      driveFileId: found.id,
      driveModifiedTime: found.modifiedTime,
    });
    void showViewer(app, id);
  } catch (error) {
    console.error('Could not get the model from Drive', error);
    status.textContent = '';
    button.disabled = false;
    toast(t('drive.failed'), true);
  }
}

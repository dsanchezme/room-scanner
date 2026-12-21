import {
  deleteModel,
  getModel,
  getRoom,
  listModels,
  saveColors,
  saveLayout,
  saveModel,
  type Room,
  type StoredModel,
} from '../db';
import { DriveClient } from '../drive';
import { boxFromObject, newBox, placeBox, replaceBox, rotateBox, sizeCm } from '../furniture';
import { readGlb } from '../glb';
import { getAccessToken, isGoogleConfigured } from '../google-auth';
import { t, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { resultFromGlbJson, type ModelBox, type ModelResult, type OpeningKind } from '../model-format';
import {
  OBJECT_KINDS,
  OBJECT_LAYERS,
  kindNames,
  layerCounts,
  visibleBoxes,
  type KindName,
  type ObjectKind,
  type ObjectLayer,
  withKind,
} from '../object-kinds';
import { href } from '../router';
import {
  askText,
  bindMenu,
  dimensionChip,
  frame,
  icons,
  loadingLine,
  openSheet,
  toast,
  topBar,
  withBusyToast,
  type MenuItem,
} from '../ui';
import type { ColorMode, RoomViewer, ViewMode } from '../viewer3d';
import { isObjectScan } from '../objects';
import { finishRows, layoutRows, planSegments, type FinishRow, type LayoutRow } from '../layout-list';
import type { Tab } from '../router';

/**
 * The processed model of a space: its dimensions with their status, warnings, the 3D view and
 * the furniture list. When the model is not on this device yet (it was processed on the PC),
 * it offers to download it from Google Drive. three.js loads only when a model is shown.
 *
 * A scanned object shows its sizes and its model, and can be placed in any processed space: it
 * then appears there as a box of its size with its own model inside, to see whether it fits.
 */

export async function showViewer(app: HTMLElement, id: string) {
  const [room, model] = await Promise.all([getRoom(id), getModel(id)]);
  const isObject = room ? isObjectScan(room) : model?.result.kind === 'object';
  const tab: Tab = isObject ? 'objects' : 'projects';
  const back = room
    ? { href: href({ name: 'space', id }), label: room.name }
    : isObject
      ? { href: href({ name: 'objects' }), label: t('objects.title') }
      : { href: href({ name: 'pc' }), label: t('pc.title') };
  const name = room?.name ?? model?.result.roomName ?? t('viewer.title');

  if (!model) {
    app.innerHTML = frame(
      tab,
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
    tab,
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
        ${
          isObject
            ? ''
            : `<div class="segmented" role="radiogroup" aria-label="${t('viewer.mode3d')}">
          <button role="radio" aria-checked="true" data-view="3d">${t('viewer.mode3d')}</button>
          <button role="radio" aria-checked="false" data-view="plan">${t('viewer.modePlan')}</button>
        </div>`
        }
      </div>
      <div class="viewer-canvas" data-role="canvas">${loadingLine(t('viewer.loading'), 'muted viewer-loading')}</div>
      ${isObject ? placeSection(result) : `${layoutSection(result)}${finishSection(result, model.colors)}${furnitureSection(result)}`}
    </main>`,
  );

  const menu: MenuItem[] = [
    { label: t('viewer.download'), run: () => download(model) },
    {
      label: t('viewer.delete'),
      danger: true,
      run: async () => {
        await withBusyToast(t('common.deleting'), () => deleteModel(id));
        toast(t('viewer.deleted'));
        location.hash = back.href;
      },
    },
  ];
  bindMenu(app, menu);

  const canvas = $<HTMLElement>(app, '[data-role=canvas]');
  if (isObject) {
    app.querySelector('[data-act=place]')?.addEventListener('click', () => void openPlaceSheet(id, name, result));
    return showObjectModel(app, canvas, model);
  }
  return showSpaceModel(app, canvas, id, model);
}

/** A room's walls, doors, arches and windows with their sizes, when the model has them (made on a phone). */
function layoutSection(result: ModelResult): string {
  const rows = layoutRows(result);
  if (!rows.length) return '';
  const chip = (row: LayoutRow) =>
    `<span class="chip ${row.status === 'MEASURED' ? 'chip-measured' : 'chip-estimated'}">${t(row.status === 'MEASURED' ? 'chip.measured' : 'chip.estimated')}</span>`;
  const item = (row: LayoutRow) => {
    if (row.kind === 'wall') {
      return `<li class="furniture-row"><div class="furniture-main"><span class="grow"><strong>${escapeHtml(t('viewer.wall', { n: row.n }))}</strong>
        <span class="muted small">${escapeHtml(t('viewer.wall.length', { length: row.lengthCm ?? '—' }))}</span></span>${chip(row)}</div></li>`;
    }
    const details = [
      t('viewer.opening.size', { width: row.widthCm ?? '—', height: row.heightCm ?? '—' }),
      t('viewer.opening.on', { n: row.wall }),
      ...(row.bottomCm != null ? [t('viewer.opening.bottom', { height: `${row.bottomCm} cm` })] : []),
      ...(row.round ? [t('viewer.opening.roundTop')] : []),
    ].join(' · ');
    const name = `${t(OPENING_NAME[row.kind])} ${row.n}`;
    return `<li class="furniture-row"><div class="furniture-main"><span class="grow"><strong>${escapeHtml(name)}</strong>
      <span class="muted small">${escapeHtml(details)}</span></span>
      ${row.unsure ? `<span class="chip chip-pending">${t('viewer.opening.unsure')}</span>` : chip(row)}</div></li>`;
  };
  return `<section class="group">
      <h2 class="section-label">${t('viewer.layout')}</h2>
      <p class="muted small">${t('viewer.layout.hint')}</p>
      <ul class="furniture">${rows.map(item).join('')}</ul>
    </section>`;
}

/** What a part of the model is called in the colors list. */
function finishName(row: FinishRow): string {
  if (row.kind === 'wall') return t('viewer.wall', { n: row.n });
  if (row.kind === 'column') return t('viewer.column', { n: row.n });
  if (row.kind === 'floor') return t('viewer.floor');
  if (row.kind === 'ceiling') return t(row.translucent ? 'viewer.roofTranslucent' : 'viewer.ceiling');
  return `${t(OPENING_NAME[row.kind])} ${row.n}`;
}

/** Each kind of opening's name in the lists. */
const OPENING_NAME = { door: 'viewer.door', window: 'viewer.window', arch: 'viewer.arch' } as const satisfies Record<
  OpeningKind,
  MessageKey
>;

/** The color of each part (phone models): picked from the photos, changed with a color input. */
function finishSection(result: ModelResult, colors: Record<string, string> = {}): string {
  const rows = finishRows(result, colors);
  if (!rows.length) return '';
  const item = (row: FinishRow) => {
    const name = finishName(row);
    const p = row.pattern;
    const pattern = p
      ? `<span class="muted small">${escapeHtml(
          p.kind === 'tiles'
            ? t('viewer.pattern.tiles', { a: p.sizesCm[0] ?? '—', b: p.sizesCm[1] ?? '—' })
            : t('viewer.pattern.planks', { a: p.sizesCm[0] ?? '—' }),
        )}</span>`
      : '';
    return `<li class="furniture-row"><div class="furniture-main"><span class="grow"><strong>${escapeHtml(name)}</strong>${pattern}</span>
      ${p ? `<span class="chip ${p.status === 'MEASURED' ? 'chip-measured' : 'chip-estimated'}">${t(p.status === 'MEASURED' ? 'chip.measured' : 'chip.estimated')}</span>` : ''}
      ${row.edited ? `<span class="chip">${t('viewer.finishes.edited')}</span>` : ''}
      <input type="color" class="swatch" data-part="${escapeHtml(row.part)}" value="${row.color}" aria-label="${escapeHtml(t('viewer.pickColor', { name }))}"></div></li>`;
  };
  return `<section class="group" data-role="finishes">
      <h2 class="section-label">${t('viewer.finishes')}</h2>
      <p class="muted small">${t('viewer.finishes.hint')}</p>
      <ul class="furniture">${rows.map(item).join('')}</ul>
      ${rows.some((r) => r.edited) ? `<button class="text-button" data-act="reset-colors">${t('viewer.finishes.reset')}</button>` : ''}
    </section>`;
}

/** The colors list's inputs: each change shows at once on the model and is kept on this device. */
function bindFinishes(app: HTMLElement, id: string, model: StoredModel, viewer: RoomViewer) {
  const section = app.querySelector<HTMLElement>('[data-role=finishes]');
  if (!section) return;
  let colors: Record<string, string> = { ...(model.colors ?? {}) };
  const scanned = (part: string) => model.result.finishes?.find((f) => f.part === part)?.color ?? '#ffffff';
  for (const [part, color] of Object.entries(colors)) viewer.setPartColor(part, color, scanned(part));
  const redraw = () => {
    section.outerHTML = finishSection(model.result, colors);
    bindFinishes(app, id, { ...model, colors }, viewer);
  };
  section.addEventListener('input', (e) => {
    const input = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-part]');
    if (input) viewer.setPartColor(input.dataset.part!, input.value, scanned(input.dataset.part!));
  });
  section.addEventListener('change', async (e) => {
    const input = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-part]');
    if (!input) return;
    const part = input.dataset.part!;
    const picked = input.value.toLowerCase();
    // Picking the scanned color again is the same as not having changed it.
    colors = Object.fromEntries(
      Object.entries({ ...colors, [part]: picked }).filter(([k, c]) => k !== part || c !== scanned(part)),
    );
    await saveColors(id, colors);
    redraw();
  });
  section.querySelector('[data-act=reset-colors]')?.addEventListener('click', async () => {
    for (const part of Object.keys(colors)) viewer.setPartColor(part, null, scanned(part));
    colors = {};
    await saveColors(id, colors);
    redraw();
  });
}

/** The object list of a space: layers to hide, and boxes to move, turn, name, sort and add. */
function furnitureSection(result: ModelResult): string {
  return `<p class="muted small">${t('viewer.hint')}</p>
      <section class="group">
        <h2 class="section-label">${t('viewer.furniture')}</h2>
        <div class="layer-toggles" role="group" aria-label="${t('viewer.layers')}" data-role="layers"></div>
        <ul class="furniture" data-role="furniture"></ul>
        <div class="actions-row">
          <button class="secondary" data-act="add">${icons.plus()} ${t('viewer.add')}</button>
          ${result.objects.length ? `<button class="ghost" data-act="reset">${t('viewer.reset')}</button>` : ''}
        </div>
      </section>`;
}

/** For an object: place it in a processed space, once its three sizes are known. */
function placeSection(result: ModelResult): string {
  const { length, width, height } = result.dimensions;
  const sized = [length, width, height].every((d) => d.valueCm != null && d.status !== 'PENDING');
  return `<section class="group">
      <h2 class="section-label">${t('objects.place')}</h2>
      <p class="muted small">${t(sized ? 'objects.place.hint' : 'objects.place.noScale')}</p>
      <button class="secondary" data-act="place" ${sized ? '' : 'disabled'}>${icons.plus()} ${t('objects.place.choose')}</button>
    </section>`;
}

/** Lists the processed spaces on this device; the chosen one gets the object as a box. */
async function openPlaceSheet(objectId: string, objectName: string, object: ModelResult) {
  const spaces = (await listModels()).filter((m) => m.result.kind !== 'object');
  const rooms = new Map<string, Room | undefined>(
    await Promise.all(spaces.map(async (m) => [m.roomId, await getRoom(m.roomId)] as const)),
  );
  const label = (m: StoredModel) => rooms.get(m.roomId)?.name || m.result.roomName || t('viewer.title');
  const { sheet, close } = openSheet(
    `<div class="sheet-form">
      <h2>${t('objects.place.title')}</h2>
      ${
        spaces.length
          ? `<div class="options">${spaces
              .map(
                (m) =>
                  `<button class="card row-card" data-space="${escapeHtml(m.roomId)}"><span class="grow"><strong>${escapeHtml(label(m))}</strong></span>${icons.chevron()}</button>`,
              )
              .join('')}</div>`
          : `<p class="muted">${t('objects.place.none')}</p>`
      }
      <div class="actions"><button type="button" class="ghost" data-act="cancel">${t('common.cancel')}</button></div>
    </div>`,
    t('objects.place.title'),
  );
  sheet.querySelectorAll<HTMLButtonElement>('[data-space]').forEach((button) =>
    button.addEventListener('click', async () => {
      const space = spaces.find((m) => m.roomId === button.dataset.space);
      if (!space) return;
      const box = boxFromObject(objectId, objectName, object, space.objects, space.result.outline);
      if (!box) return;
      await saveLayout(space.roomId, [...space.objects, box]);
      close();
      toast(t('objects.place.done', { name: label(space) }));
      location.hash = href({ name: 'view', id: space.roomId });
    }),
  );
}

/** A scanned object on its own: its model, in real colors or the clean grey look. */
async function showObjectModel(app: HTMLElement, canvas: HTMLElement, model: StoredModel) {
  const { RoomViewer, webglSupported } = await import('../viewer3d');
  if (!webglSupported()) {
    canvas.innerHTML = `<p class="empty">${t('viewer.webgl')}</p>`;
    return;
  }
  // The "Loading the model…" line stays over the canvas until the model is in.
  const viewer = new RoomViewer(canvas, { onSelect: () => {}, onDrag: () => {}, onDragEnd: () => {} });
  addEventListener('hashchange', () => viewer.dispose(), { once: true });
  bindColorToggle(app, viewer);
  try {
    await viewer.load(model.glb);
    canvas.querySelector('.viewer-loading')?.remove();
  } catch (error) {
    console.error('Could not load the model', error);
    canvas.innerHTML = `<p class="empty">${t('pc.openFile.failed')}</p>`;
  }
}

function bindColorToggle(app: HTMLElement, viewer: RoomViewer) {
  app.querySelectorAll<HTMLButtonElement>('[data-color]').forEach((button) =>
    button.addEventListener('click', () => {
      choose(app, 'data-color', button);
      viewer.setColorMode(button.dataset.color as ColorMode);
    }),
  );
}

/** A space: its model, the plan view and the furniture boxes, with placed objects inside theirs. */
async function showSpaceModel(app: HTMLElement, canvas: HTMLElement, id: string, model: StoredModel) {
  const { result } = model;
  const { RoomViewer, webglSupported } = await import('../viewer3d');
  if (!webglSupported()) {
    canvas.innerHTML = `<p class="empty">${t('viewer.webgl')}</p>`;
    return;
  }
  // The "Loading the model…" line stays over the canvas until the model is in.
  let boxes: ModelBox[] = model.objects;
  let selected: string | null = null;
  const hidden = hiddenLayers();
  const shown = () => visibleBoxes(boxes, hidden);
  const viewer: RoomViewer = new RoomViewer(canvas, {
    onSelect: (boxId) => {
      selected = boxId;
      refresh();
    },
    onDrag: (boxId, x, z) => {
      const box = boxes.find((b) => b.id === boxId);
      if (!box) return;
      boxes = replaceBox(boxes, placeBox(box, x, z, result.outline));
      viewer.setBoxes(shown(), selected);
    },
    onDragEnd: () => void persist(),
  });
  addEventListener('hashchange', () => viewer.dispose(), { once: true });

  const persist = async () => {
    await saveLayout(id, boxes);
    refresh();
  };
  const list = $<HTMLElement>(app, '[data-role=furniture]');
  const layers = $<HTMLElement>(app, '[data-role=layers]');
  const refresh = () => {
    const visible = shown();
    if (selected && !visible.some((b) => b.id === selected)) selected = null;
    viewer.setBoxes(visible, selected);
    layers.innerHTML = layerToggles(boxes, hidden);
    const names = kindNames(boxes);
    const away = boxes.length - visible.length;
    list.innerHTML = boxes.length
      ? visible.map((box) => furnitureRow(box, names.get(box.id)!, box.id === selected)).join('') +
        (away ? `<li class="muted small">${t('viewer.layers.hidden', { n: away })}</li>` : '')
      : `<li class="muted small">${t('viewer.furniture.empty')}</li>`;
  };
  layers.addEventListener('click', (e) => {
    const layer = (e.target as HTMLElement).closest<HTMLElement>('[data-layer]')?.dataset.layer as ObjectLayer;
    if (!layer) return;
    if (hidden.has(layer)) hidden.delete(layer);
    else hidden.add(layer);
    saveHiddenLayers(hidden);
    refresh();
  });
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
    } else if (act === 'kind') {
      const kind = await askKind(box.kind);
      if (kind === undefined) return;
      boxes = replaceBox(boxes, withKind(box, kind));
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
  bindColorToggle(app, viewer);
  app.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) =>
    button.addEventListener('click', () => {
      choose(app, 'data-view', button);
      viewer.setViewMode(button.dataset.view as ViewMode);
    }),
  );

  try {
    await viewer.load(model.glb);
    canvas.querySelector('.viewer-loading')?.remove();
  } catch (error) {
    console.error('Could not load the model', error);
    canvas.innerHTML = `<p class="empty">${t('pc.openFile.failed')}</p>`;
    return;
  }
  viewer.setLayout(planSegments(result));
  bindFinishes(app, id, model, viewer);
  refresh();
  await loadPlacedObjects(viewer, boxes);
  refresh();
}

/** Loads the models of the scanned objects placed in a space; a missing one stays a plain box. */
async function loadPlacedObjects(viewer: RoomViewer, boxes: readonly ModelBox[]) {
  const ids = [...new Set(boxes.map((b) => b.objectId).filter((x): x is string => !!x))];
  for (const objectId of ids) {
    const object = await getModel(objectId);
    if (!object) continue;
    try {
      await viewer.setObjectModel(objectId, object.glb);
    } catch (error) {
      console.error('Could not load a placed object', error);
    }
  }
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

/** The name of a kind of object, in the user's language. */
const kindLabel = (kind: ObjectKind) => t(`objectKind.${kind}` as MessageKey);

/** A row of the object list: its name (the user's, or its kind), its size, and its actions. */
function furnitureRow(box: ModelBox, name: KindName, selected: boolean): string {
  const size = sizeCm(box);
  const kind = kindLabel(name.kind);
  const title = box.label.trim() || (name.n ? t('viewer.kind.numbered', { kind, n: name.n }) : kind);
  // A row named by the user says its kind too; a kind the app found says where from.
  const from =
    name.from === 'photos'
      ? t('viewer.kind.seen', { n: name.photos ?? 0 })
      : name.from === 'size'
        ? t('viewer.kind.guess')
        : '';
  const about = [box.label.trim() ? kind : '', from, t('viewer.size', size)].filter(Boolean).join(' · ');
  return `<li class="furniture-row${selected ? ' selected' : ''}" data-box="${escapeHtml(box.id)}">
    <button class="furniture-main" aria-expanded="${selected}">
      <span class="grow"><strong>${escapeHtml(title)}</strong>
      <span class="muted small">${escapeHtml(about)}</span></span>
      <span class="chip ${box.status === 'MEASURED' ? 'chip-measured' : 'chip-estimated'}">${t(box.status === 'MEASURED' ? 'chip.measured' : 'chip.estimated')}</span>
    </button>
    ${
      selected
        ? `<div class="furniture-actions">
      <button class="chip-button" data-act="rotate">${t('viewer.rotate')}</button>
      <button class="chip-button" data-act="kind">${t('viewer.kind')}</button>
      <button class="chip-button" data-act="rename">${t('viewer.rename')}</button>
      <button class="chip-button danger-text" data-act="remove">${t('viewer.remove')}</button>
    </div>`
        : ''
    }
  </li>`;
}

/** The layer switches over the object list: one per layer that has boxes, or is off. */
function layerToggles(boxes: readonly ModelBox[], hidden: ReadonlySet<ObjectLayer>): string {
  const counts = layerCounts(boxes);
  return OBJECT_LAYERS.filter((l) => counts[l] > 0 || hidden.has(l))
    .map(
      (l) =>
        `<button class="chip-button layer-toggle" data-layer="${l}" aria-pressed="${!hidden.has(l)}">${t(`layer.${l}` as MessageKey)} · ${counts[l]}</button>`,
    )
    .join('');
}

/** The layers the user turned off, kept on this device for every space. */
const LAYERS_KEY = 'room-scanner.hiddenLayers';

function hiddenLayers(): Set<ObjectLayer> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(LAYERS_KEY) ?? '[]');
    return new Set(OBJECT_LAYERS.filter((l) => Array.isArray(stored) && stored.includes(l)));
  } catch {
    return new Set();
  }
}

function saveHiddenLayers(hidden: ReadonlySet<ObjectLayer>) {
  localStorage.setItem(LAYERS_KEY, JSON.stringify([...hidden]));
}

/**
 * Asks what an object is. Resolves to the kind picked, null to let the app guess again, or
 * undefined when the sheet is closed without a choice.
 */
function askKind(current: ObjectKind | undefined): Promise<ObjectKind | null | undefined> {
  return new Promise((resolve) => {
    let answer: ObjectKind | null | undefined;
    const option = (value: string, label: string, on: boolean) =>
      `<button class="card row-card" data-kind="${value}" aria-pressed="${on}"><span class="grow"><strong>${escapeHtml(label)}</strong></span>${on ? icons.check() : ''}</button>`;
    const { sheet, close } = openSheet(
      `<div class="sheet-form">
        <h2>${t('viewer.kind.title')}</h2>
        <div class="options">
          ${OBJECT_KINDS.map((k) => option(k, kindLabel(k), k === current)).join('')}
          ${option('', t('viewer.kind.auto'), !current)}
        </div>
        <div class="actions"><button type="button" class="ghost" data-act="cancel">${t('common.cancel')}</button></div>
      </div>`,
      t('viewer.kind.title'),
      () => resolve(answer),
    );
    sheet.querySelectorAll<HTMLButtonElement>('[data-kind]').forEach((button) =>
      button.addEventListener('click', () => {
        answer = (button.dataset.kind as ObjectKind) || null;
        close();
      }),
    );
  });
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
  status.innerHTML = loadingLine(t('viewer.checkingDrive'));
  try {
    await getAccessToken(); // consent popup: needs this click
    const drive = new DriveClient(getAccessToken);
    const found = await drive.findModel(id);
    if (!found) {
      status.textContent = t('viewer.notInDrive');
      button.disabled = false;
      return;
    }
    status.innerHTML = loadingLine(t('viewer.downloading'));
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

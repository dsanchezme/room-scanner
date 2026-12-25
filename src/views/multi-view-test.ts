import { unzip } from 'fflate';
import { watchCaptures, type WatchState } from '../auto-transfer';
import { DriveClient } from '../drive';
import { detectFeatures, toGrey } from '../features';
import { getAccessToken, hasToken, isGoogleConfigured } from '../google-auth';
import { formatBytes } from '../format';
import { $, escapeHtml } from '../html';
import { getLocale, t } from '../i18n';
import {
  addPoints,
  cameraAtSize,
  compareWithTape,
  groupPhotos,
  matchPair,
  measureRoom,
  modelSize,
  photoPairs,
  readWalk,
  SIDES,
  solveScales,
  sureDepth,
  turned,
  WalkError,
  type Match,
  type MeasuredRoom,
  type Side,
  type Sizes,
  type TapeCheck,
  type Walk,
} from '../multi-view';
import {
  forgetMultiViewModels,
  MULTI_VIEW_MODELS,
  MultiViewModel,
  multiViewMissing,
  type MultiViewModelName,
} from '../multi-view-model';
import { modelInput, type ValueMap } from '../photo-depth';
import { href } from '../router';
import { dimensionChip, frame, loadingLine, toast, topBar, withBusy } from '../ui';

/**
 * A developer test for a PC's browser, with nothing to install: a room walked with AR (its
 * exported .zip) is measured from depth maps a multi-view model makes on the graphics card, and
 * compared with the tape. The rules are in `multi-view.ts`; this reads the file, feeds the model
 * and shows the numbers. The photos stay in the page; nothing is saved. Thin.
 */

const MODEL_NAMES = Object.keys(MULTI_VIEW_MODELS) as MultiViewModelName[];
const modelBytes = (name: MultiViewModelName) =>
  MULTI_VIEW_MODELS[name].graph.bytes + MULTI_VIEW_MODELS[name].weights.bytes;

/** How often Drive is asked for a new capture. */
const WATCH_EVERY_MS = 20_000;
/** Details are matched on pictures this long, as when a room is processed on the phone (`phone-worker.ts`). */
const FEATURE_SIDE = 480;
const FEATURES = 500;
const FEATURE_SPACING = 5;
/** Pairs of photos matched before the page gets to draw again. */
const PAIRS_AT_ONCE = 25;

interface Outcome {
  model: MultiViewModelName;
  photos: number;
  skipped: number;
  /** Photos whose scale could be told: only these make the room. */
  scaled: number;
  matches: number;
  points: number;
  seconds: number;
  room: MeasuredRoom;
}

/** A result on the screen, which can be compared again when the tape's values change. */
interface ShownOutcome {
  compare(tape: Sizes): void;
}

export async function showMultiViewTest(app: HTMLElement) {
  app.innerHTML = frame(
    'settings',
    `${topBar({ back: { href: href({ name: 'settings' }), label: t('settings.title') } })}
    <header class="page-head"><h1>${t('multiView.title')}</h1></header>
    <main class="content" data-role="multi-view">
      <p class="muted">${t('multiView.intro')}</p>
      <div class="multi-view-form" data-role="form">${loadingLine(t('multiView.checking'), 'card')}</div>
      <div data-role="result" aria-live="polite"></div>
    </main>`,
  );
  const page = $(app, '[data-role=multi-view]');
  const form = $(page, '[data-role=form]');
  const result = $(page, '[data-role=result]');
  const missing = await multiViewMissing();
  if (!page.isConnected) return;
  if (missing) {
    form.innerHTML = `<p class="card">${t(missing === 'webgpu' ? 'multiView.noWebgpu' : 'multiView.oldBrowser')}</p>`;
    return;
  }
  const locale = getLocale();
  form.innerHTML = `
    <fieldset class="kinds"><legend>${t('multiView.model')}</legend>${MODEL_NAMES.map(
      (name, i) => `<label class="kind-option">
        <input type="radio" name="multi-view-model" value="${name}" ${i === 0 ? 'checked' : ''}>
        <span><strong>${t(`multiView.model.${name}`)}</strong><span class="muted small">${t('multiView.model.size', { size: formatBytes(modelBytes(name), locale) })}</span></span>
      </label>`,
    ).join('')}</fieldset>
    <p class="muted small">${t('multiView.download')}</p>
    ${
      isGoogleConfigured()
        ? `<div class="card send-card"><span class="grow"><strong>${t('multiView.watch.title')}</strong><span class="muted small">${t('multiView.watch.hint')}</span><span class="small" data-role="watch" role="status"></span></span>
      <button class="secondary" data-act="watch">${t('multiView.watch.start')}</button></div>`
        : ''
    }
    <label class="button secondary multi-view-file">${t('multiView.file')}
      <input type="file" accept=".zip,application/zip" data-act="file" class="visually-hidden"></label>
    <div class="multi-view-form" data-role="walk"></div>
    <button class="primary" data-act="run" disabled>${t('multiView.run')}</button>
    <div data-role="progress"></div>
    <button class="secondary" data-act="forget">${t('multiView.forget')}</button>`;

  const run = $<HTMLButtonElement>(form, '[data-act=run]');
  const file = $<HTMLInputElement>(form, '[data-act=file]');
  const forget = $<HTMLButtonElement>(form, '[data-act=forget]');
  const walkSlot = $(form, '[data-role=walk]');
  let loaded: { walk: Walk; files: Record<string, Uint8Array> } | null = null;
  /** The latest load, so a slower earlier one does not replace it. */
  let latest: Blob | null = null;
  let measuring: Promise<void> | null = null;
  let shown: ShownOutcome | null = null;

  /** Opens an archive, chosen here or come from the phone. False when it cannot be measured. */
  const load = async (archive: Blob, name: string): Promise<boolean> => {
    latest = archive;
    loaded = shown = null;
    run.disabled = true;
    result.innerHTML = '';
    walkSlot.innerHTML = loadingLine(t('multiView.reading'));
    try {
      const files = await unzipped(archive);
      if (latest !== archive) return false; // another one was opened meanwhile
      loaded = { walk: readWalk(files), files };
      walkSlot.innerHTML = walkForm(loaded.walk, name);
      run.disabled = false;
      return true;
    } catch (error) {
      if (latest !== archive) return false;
      console.error('Reading the capture failed', error);
      const code = error instanceof WalkError ? error.code : 'notCapture';
      walkSlot.innerHTML = `<p><strong>${escapeHtml(name)}</strong></p>
        <p class="warning-text" role="alert">${t(`multiView.error.${code}`)}</p>`;
      return false;
    }
  };

  /** Measures the open capture and shows the result. */
  const start = async () => {
    if (!loaded) return;
    const { walk, files } = loaded;
    const model = $<HTMLInputElement>(form, '[name=multi-view-model]:checked').value as MultiViewModelName;
    const progress = $(form, '[data-role=progress]');
    const say = (text: string) => (progress.innerHTML = loadingLine(text));
    result.innerHTML = '';
    shown = null;
    file.disabled = forget.disabled = true;
    try {
      const done = await withBusy(run, t('multiView.running'), () =>
        measure(walk, files, model, say, () => page.isConnected),
      );
      if (done) shown = showOutcome(result, done.outcome, done.points, walk, typedTape(walkSlot));
    } catch (error) {
      console.error('The multi-view test failed', error);
      result.innerHTML = `<div class="card"><p class="warning-text" role="alert">${t('multiView.failed')}</p>
        <p class="muted small">${escapeHtml(error instanceof Error ? error.message : error)}</p></div>`;
    } finally {
      progress.innerHTML = '';
      file.disabled = forget.disabled = false;
    }
  };
  const measureLoaded = () => (measuring ??= start().finally(() => (measuring = null)));

  file.addEventListener('change', () => {
    const chosen = file.files?.[0];
    if (chosen) void load(chosen, chosen.name);
  });
  run.addEventListener('click', () => void measureLoaded());
  // The tape is only compared, so a value typed after measuring needs no new run.
  walkSlot.addEventListener('input', () => shown?.compare(typedTape(walkSlot)));

  const watch = form.querySelector<HTMLButtonElement>('[data-act=watch]');
  if (watch) {
    receiveCaptures(watch, $(form, '[data-role=watch]'), page, async (archive, name) => {
      await measuring; // one the user started
      const problem = await walkProblem(archive);
      if (problem) return toast(`${name}: ${t(`multiView.error.${problem}`)}`, true); // what is on the screen stays
      if (await load(archive, name)) await measureLoaded();
    });
  }

  forget.addEventListener('click', async () => {
    const had = await withBusy(forget, t('multiView.forgetting'), forgetMultiViewModels);
    toast(t(had ? 'multiView.forgotten' : 'multiView.nothingKept'));
  });
}

/**
 * The button that receives captures from the phone through Drive (`auto-transfer.ts`) while the
 * page stays open. Google's permission lasts about an hour and needs a click to renew.
 */
function receiveCaptures(
  button: HTMLButtonElement,
  status: HTMLElement,
  page: HTMLElement,
  receive: (archive: Blob, name: string) => Promise<void>,
) {
  let watching: object | null = null;
  let after: string | null = null;
  const say = (state: WatchState) => {
    const text =
      state.phase === 'downloading'
        ? t('multiView.watch.downloading', {
            name: state.capture.name,
            size: formatBytes(state.capture.size, getLocale()),
          })
        : t(`multiView.watch.${state.phase}`);
    status.innerHTML = loadingLine(escapeHtml(text));
  };
  button.addEventListener('click', async () => {
    if (watching) {
      watching = null;
      status.innerHTML = '';
      button.textContent = t('multiView.watch.start');
      return;
    }
    status.innerHTML = '';
    try {
      await withBusy(button, t('multiView.watch.connecting'), getAccessToken); // Google's popup needs this click
    } catch (error) {
      console.error('Google sign-in failed', error);
      status.innerHTML = `<span class="warning-text">${t('multiView.watch.failed')}</span>`;
      return;
    }
    const mine = (watching = {});
    button.textContent = t('multiView.watch.stop');
    const drive = new DriveClient(getAccessToken);
    const ended = await watchCaptures(
      {
        ready: hasToken,
        list: () => drive.listCaptures(),
        download: (id) => drive.download(id),
        pause: () => new Promise((resolve) => setTimeout(resolve, WATCH_EVERY_MS)),
      },
      after,
      {
        wanted: () => watching === mine && page.isConnected,
        tell: say,
        receive: async (capture, archive) => {
          after = capture.modifiedTime;
          status.textContent = t('multiView.watch.received', { name: capture.name });
          await receive(archive, capture.name);
        },
      },
    );
    if (ended.reason !== 'expired' || watching !== mine) return;
    watching = null;
    button.textContent = t('multiView.watch.start');
    status.innerHTML = `<span class="warning-text">${t('multiView.watch.expired')}</span>`;
  });
}

/** The archive's manifest and photos (its other files are not needed). */
async function unzipped(file: Blob): Promise<Record<string, Uint8Array>> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) =>
    unzip(bytes, { filter: (f) => f.name === 'manifest.json' || f.name.startsWith('photos/') }, (error, files) =>
      error ? reject(error) : resolve(files),
    ),
  );
}

/** Why an archive cannot be measured; null when it can. */
async function walkProblem(archive: Blob): Promise<WalkError['code'] | null> {
  try {
    readWalk(await unzipped(archive));
    return null;
  } catch (error) {
    return error instanceof WalkError ? error.code : 'notCapture';
  }
}

/** What the archive holds, and the tape's values to check or type. */
function walkForm(walk: Walk, name: string): string {
  const field = (side: Side) => {
    const m = walk.tape[side];
    return `<label class="field"><span>${t('multiView.tape', { side: t(`multiView.side.${side}`) })}</span>
      <input type="number" inputmode="decimal" min="1" max="5000" step="0.1" data-side="${side}" value="${m == null ? '' : Math.round(m * 1000) / 10}"></label>`;
  };
  return `<p><strong>${escapeHtml(name)}</strong><br>${t('multiView.found', { photos: walk.photos.length, skipped: walk.skipped })}</p>
    ${SIDES.map(field).join('')}`;
}

function typedTape(slot: HTMLElement): Sizes {
  const meters = (side: Side) => {
    const cm = $<HTMLInputElement>(slot, `[data-side=${side}]`).valueAsNumber;
    return cm > 0 ? cm / 100 : null;
  };
  return { length: meters('length'), width: meters('width'), height: meters('height') };
}

/** Runs the whole test; null when the user left the screen. */
async function measure(
  walk: Walk,
  files: Record<string, Uint8Array>,
  name: MultiViewModelName,
  say: (text: string) => void,
  wanted: () => boolean,
): Promise<{ outcome: Outcome; points: Float32Array } | null> {
  const locale = getLocale();
  say(t('multiView.loading'));
  const model = await MultiViewModel.load(name, (bytes, total) =>
    say(
      bytes < total
        ? t('multiView.downloading', { done: formatBytes(bytes, locale), total: formatBytes(total, locale) })
        : t('multiView.preparing'),
    ),
  );
  try {
    const start = performance.now();
    const size = modelSize(walk.photos[0].width, walk.photos[0].height);
    const plane = size.width * size.height;
    const groups = groupPhotos(walk.photos.length);
    // The scales are told from every pixel; the room is made only of those the model is surest of.
    const depths: ValueMap[] = [];
    const sure: ValueMap[] = [];
    for (const [g, [from, to]] of groups.entries()) {
      if (!wanted()) return null;
      say(t('multiView.group', { n: g + 1, total: groups.length }));
      const photos = walk.photos.slice(from, to);
      const pictures = new Float32Array(photos.length * 3 * plane);
      for (const [i, photo] of photos.entries()) {
        const pixels = await pixelsOf(files[photo.file], size.width, size.height);
        pictures.set(modelInput(pixels, size.width, size.height), i * 3 * plane);
      }
      const maps = await model.run(pictures, photos.length, size.width, size.height);
      const kept = sureDepth(maps.depth, maps.confidence);
      const mapOf = (all: Float32Array, i: number) => ({ data: all.subarray(i * plane, (i + 1) * plane), ...size });
      photos.forEach((_, i) => {
        depths.push(mapOf(maps.depth, i));
        sure.push(mapOf(kept, i));
      });
    }
    const found = await matchWalk(walk, files, say, wanted);
    if (!found) return null;
    say(t('multiView.fitting'));
    await nextTurn();
    const scales = solveScales(found.cams, depths, found.matches);
    const points: number[] = [];
    scales.forEach((scale, i) => {
      if (scale != null) addPoints(points, walk.photos[i], sure[i], scale);
    });
    if (!points.length) throw new Error(t('multiView.noScale'));
    const cloud = new Float32Array(points);
    const room = measureRoom(cloud);
    return {
      points: cloud,
      outcome: {
        model: name,
        photos: walk.photos.length,
        skipped: walk.skipped,
        scaled: scales.filter((scale) => scale != null).length,
        matches: found.matches.length,
        points: cloud.length / 3,
        seconds: (performance.now() - start) / 1000,
        room,
      },
    };
  } finally {
    model.release();
  }
}

/** Lets the page draw before more work keeps it busy. */
const nextTurn = () => new Promise((resolve) => setTimeout(resolve));

/** The details the walk's photos share, and their cameras; null when the user left the screen. */
async function matchWalk(
  walk: Walk,
  files: Record<string, Uint8Array>,
  say: (text: string) => void,
  wanted: () => boolean,
) {
  const { width, height } = walk.photos[0];
  const k = Math.min(1, FEATURE_SIDE / Math.max(width, height));
  const size = { width: Math.round(width * k), height: Math.round(height * k) };
  const everywhere = { ...size, data: new Uint8Array(size.width * size.height).fill(1) };
  const views = [];
  for (const [i, photo] of walk.photos.entries()) {
    if (!wanted()) return null;
    say(t('multiView.details', { n: i + 1, total: walk.photos.length }));
    const grey = toGrey(await pixelsOf(files[photo.file], size.width, size.height), size.width, size.height);
    views.push({
      cam: cameraAtSize(photo, size.width, size.height),
      features: detectFeatures(grey, everywhere, FEATURES, FEATURE_SPACING),
    });
  }
  const cams = views.map((v) => v.cam);
  const pairs = photoPairs(cams);
  const matches: Match[] = [];
  for (const [n, pair] of pairs.entries()) {
    if (n % PAIRS_AT_ONCE === 0) {
      if (!wanted()) return null;
      say(t('multiView.matching', { percent: Math.round((100 * n) / pairs.length) }));
      await nextTurn();
    }
    for (const match of matchPair(views, pair)) matches.push(match);
  }
  return { cams, matches };
}

/** A photo's pixels at a size. */
async function pixelsOf(jpeg: Uint8Array, width: number, height: number): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }), {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'high',
  });
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('No 2D canvas');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, width, height).data;
}

function showOutcome(slot: HTMLElement, outcome: Outcome, points: Float32Array, walk: Walk, tape: Sizes): ShownOutcome {
  let checks: TapeCheck[] = [];
  const chip = (m: number | null, status: 'MEASURED' | 'ESTIMATED') =>
    dimensionChip({ valueCm: m == null ? null : Math.round(m * 1000) / 10, status: m == null ? 'PENDING' : status });
  const error = (c: TapeCheck) => {
    if (c.error == null || c.tape == null) return '—';
    const sign = c.error >= 0 ? '+' : '−';
    return `${sign}${Math.abs(c.error * 100).toFixed(1)} cm (${sign}${Math.abs((c.error / c.tape) * 100).toFixed(1)} %)`;
  };
  slot.innerHTML = `
    <section class="group">
      <h2 class="section-label">${t('multiView.result')}</h2>
      <table class="card multi-view-table">
        <thead><tr><td></td><th scope="col">${t('multiView.col.found')}</th><th scope="col">${t('multiView.col.tape')}</th><th scope="col">${t('multiView.col.error')}</th></tr></thead>
        <tbody></tbody>
      </table>
      <p class="small">${t('multiView.stats', {
        used: outcome.scaled,
        photos: outcome.photos,
        points: outcome.points.toLocaleString(getLocale()),
        seconds: Math.round(outcome.seconds),
      })}</p>
      <canvas class="card multi-view-plan" width="640" height="640" role="img" aria-label="${t('multiView.plan')}"></canvas>
      <p class="muted small">${t('multiView.plan')}</p>
      <button class="secondary" data-act="copy">${t('multiView.copy')}</button>
    </section>`;
  const compare = (typed: Sizes) => {
    checks = compareWithTape(outcome.room.sizes, typed);
    $(slot, 'tbody').innerHTML = checks
      .map(
        (c) =>
          `<tr><th scope="row">${t(`multiView.side.${c.side}`)}</th><td>${chip(c.found, 'ESTIMATED')}</td><td>${chip(c.tape, 'MEASURED')}</td><td>${error(c)}</td></tr>`,
      )
      .join('');
  };
  compare(tape);
  drawPlan($<HTMLCanvasElement>(slot, 'canvas'), points, outcome.room, walk);
  $(slot, '[data-act=copy]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ ...outcome, checks }, null, 2));
      toast(t('multiView.copied'));
    } catch (error) {
      console.error('Copying failed', error);
      toast(t('multiView.copyFailed'), true);
    }
  });
  return { compare };
}

/** The points seen from above, the walls fitted to them and where the photos were taken. */
function drawPlan(canvas: HTMLCanvasElement, points: Float32Array, room: MeasuredRoom, walk: Walk) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const cloud = turned(points, room.yaw);
  const cameras = turned(
    walk.photos.flatMap((p) => p.camera.center),
    room.yaw,
  );
  const step = 3 * Math.max(1, Math.floor(cloud.length / 3 / 60_000));
  // The middle 98 % of the points on both axes, so a few stray ones do not shrink the room.
  const [xs, zs] = [0, 2].map((k) => {
    const v: number[] = [];
    for (let i = k; i < cloud.length; i += step) v.push(cloud[i]);
    v.sort((a, b) => a - b);
    return [v[Math.floor(v.length * 0.01)], v[Math.floor(v.length * 0.99)]];
  });
  const k = (0.88 * canvas.width) / Math.max(xs[1] - xs[0], zs[1] - zs[0]);
  const px = (x: number) => canvas.width / 2 + (x - (xs[0] + xs[1]) / 2) * k;
  const pz = (z: number) => canvas.height / 2 + (z - (zs[0] + zs[1]) / 2) * k;
  context.fillStyle = 'rgba(140, 190, 255, 0.25)';
  for (let i = 0; i < cloud.length; i += step) context.fillRect(px(cloud[i]), pz(cloud[i + 2]), 1.5, 1.5);
  context.fillStyle = '#ffb020';
  for (let i = 0; i < cameras.length; i += 3) context.fillRect(px(cameras[i]) - 2, pz(cameras[i + 2]) - 2, 4, 4);
  context.strokeStyle = '#35d07f';
  context.lineWidth = 2;
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    context.beginPath();
    context.moveTo(x0, y0);
    context.lineTo(x1, y1);
    context.stroke();
  };
  const { x, z } = room.planes;
  for (const wall of [x.low, x.high]) if (wall) line(px(wall.position), 0, px(wall.position), canvas.height);
  for (const wall of [z.low, z.high]) if (wall) line(0, pz(wall.position), canvas.width, pz(wall.position));
}

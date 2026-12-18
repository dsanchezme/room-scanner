import { addShot, deleteShots, listShots, saveRoom, setShotMask, uid, type Room } from '../db';
import {
  anglesRound,
  belowBox,
  cameraCenter,
  middleGuess,
  expectedBox,
  fillShare,
  objectPoint,
  plausibleOutline,
  projectPoint,
  promptPoints,
  RayMeet,
  targetInView,
  turnRate,
  widthAt,
  worldRay,
} from '../ar';
import type { ArPlace, ArTarget } from '../ar';
import { ArSession, type ArFrame, type ArNow } from '../ar-session';
import { decideAr, OrbitRingProgress } from '../orbit';
import { profileOf, type OrbitRing } from '../kinds';
import { analyzePixels, THUMB_H, THUMB_W } from '../quality';
import { drawOverlay } from '../overlay';
import { encodeMaskPng } from '../png';
import {
  fitSize,
  screenToFrame,
  selectAt,
  selectParts,
  cropAround,
  cutByCrop,
  inCrop,
  type NormRect,
  type NormPoint,
  type OutlineAt,
  type Selection,
  type Size,
} from '../selection';
import { Selector } from '../selector';
import { t } from '../i18n';
import { $ } from '../html';
import { icons, openSheet, spinner } from '../ui';
import { showCoach } from './coach';

/**
 * Capture screen with AR tracking (`ar` pattern): the orbit's three rings round an object on a
 * table, with every photo placed in meters by the phone's AR (ARCore through WebXR). The user taps
 * the object once; the app outlines it, finds the table under it with a hit test, and from then on
 * knows where the camera is round it from the tracking alone: no compass, no mat. Each photo keeps
 * its camera pose and lens (`Shot.ar`) and, in the background, the object's outline.
 *
 * Photos are placed in one AR session's space, which the next session does not share, so a capture
 * is done in one go: opening it again starts over. Device code, kept thin: the geometry is in
 * `ar.ts`, the session in `ar-session.ts` and the guidance in `decideAr` (`orbit.ts`).
 */

const DECISION_MS = 150;
/** Size of the camera picture the tap is outlined in. */
const SELECT_SIDE = 960;
/** Longest wait, when leaving, for the outlines of the last photos. */
const SAVE_OUTLINES_MS = 30_000;
/** JPEG quality of the photos. */
const PHOTO_QUALITY = 0.92;
/**
 * Longest side of each photo's outline (a mask of the whole photo). Finer than other captures'
 * because the outline is made from a close crop round the object (`cropAround`), so a small
 * object keeps its detail: a 4 cm box at 30 cm spans about 150 of these pixels, not 35.
 */
const AR_MASK_SIDE = 1024;
/** Side of the crop round a tap, as a share of the picture's shorter side [ESTIMATED]. */
const TAP_CROP = 0.35;

type Mode = 'loading' | 'choosing' | 'capturing';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The camera picture as a JPEG. */
export async function toJpeg(frame: ArFrame): Promise<Blob> {
  const canvas = new OffscreenCanvas(frame.width, frame.height);
  canvas.getContext('2d')!.putImageData(new ImageData(frame.pixels, frame.width, frame.height), 0, 0);
  return canvas.convertToBlob({ type: 'image/jpeg', quality: PHOTO_QUALITY });
}

const bitmapOf = (frame: ArFrame) => createImageBitmap(new ImageData(frame.pixels, frame.width, frame.height));

export async function openArCapture(root: HTMLElement, room: Room, onExit: () => void) {
  const profile = profileOf(room);
  const existing = await listShots(room.id);
  await showCoach(root, room, () => undefined);
  // Earlier photos were placed in another session's space: they cannot be mixed with new ones.
  if (existing.length && !(await confirmStartOver())) return onExit();

  root.innerHTML = `
    <div class="capture ar-capture">
      <canvas class="overlay"></canvas>
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip"><span class="spot-label"></span><span class="segs" aria-hidden="true"></span></span>
        <span class="round-spacer"></span>
      </div>
      <div class="guide" role="status"><span class="arrow"></span>${spinner()}<span class="msg">${t('arCapture.starting')}</span></div>
      <div class="cap-bottom">
        <div class="select-bar" hidden>
          <button class="cap-button wide highlight" data-act="start-select" disabled>${t('select.start')}</button>
        </div>
        <div class="pass-hint"></div>
        <div class="progress-row"><div class="progress"><div class="bar"></div></div><span class="dots"></span></div>
        <div class="controls">
          <button class="cap-button" data-act="finish">${t('capture.finish')}</button>
          <button class="shutter" data-act="shoot" aria-label="${t('capture.shoot')}"></button>
          <button class="cap-button" data-act="next" disabled>${t('capture.nextRing')}</button>
        </div>
      </div>
      <div class="flash"></div>
    </div>`;
  const captureEl = $(root, '.capture');
  const canvas = $<HTMLCanvasElement>(root, '.overlay');
  const msg = $(root, '.msg');
  const working = $(root, '.guide .spinner');
  const setWorking = (on: boolean) => working.classList.toggle('hidden', !on);
  const arrowEl = $(root, '.arrow');
  const spotLabel = $(root, '.spot-label');
  const segs = $(root, '.segs');
  const bar = $(root, '.bar');
  const dotsEl = $(root, '.dots');
  const flash = $(root, '.flash');
  const passHint = $(root, '.pass-hint');
  const nextButton = $<HTMLButtonElement>(root, '[data-act=next]');
  const selectBar = $(root, '.select-bar');
  const startSelect = $<HTMLButtonElement>(root, '[data-act=start-select]');

  let ar: ArSession;
  try {
    ar = await ArSession.start(captureEl);
  } catch (error) {
    console.error('Could not start the AR session', error);
    showFailure(root, (await ArSession.supported()) ? t('arCapture.failed') : t('arCapture.unsupported'), onExit);
    return;
  }
  if (existing.length) await deleteShots(room.id);
  delete room.arTarget;

  let mode: Mode = 'loading';
  let running = true;
  let paused = false;
  let busy = false;
  let selecting = false;
  let spotIndex = 0;
  let ring: OrbitRingProgress | null = null;
  let lastShotAt = -Infinity;
  let aligned = false;
  let target: ArTarget | null = null;
  /** The object under the last tap and where it is, until the user confirms it. */
  let chosen: { selection: Selection; frame: Size; target: ArTarget } | null = null;
  /** Pose at the previous decision, for how fast the phone turns. */
  let previous: ArNow | null = null;
  const celebrated = new Set<number>();
  /** Rays through the middle of the object's outline in each photo: where they meet is its middle. */
  const meet = new RayMeet();
  /** Where the object was in the last outlined picture (shares): the next photo is outlined round it. */
  let lastBox: NormRect | null = null;
  /** Where the outline model is pointed in each photo: the guess from the tap, then where the rays meet. */
  const middle = (): ArTarget['point'] | null => meet.point() ?? target?.point ?? null;
  const pendingOutlines = new Set<Promise<void>>();

  const selector = new Selector();
  const currentRing = (): OrbitRing => profile.rings[Math.min(spotIndex, profile.rings.length - 1)];
  /** Where the camera is round the object at a pose, once the object is known. */
  const round = (place: ArPlace) => (target ? anglesRound(cameraCenter(place), target.point) : null);

  const setChoosing = (on: boolean) => {
    captureEl.classList.toggle('choosing', on);
    selectBar.hidden = !on;
  };

  const exit = async () => {
    if (!running) return;
    running = false;
    if (pendingOutlines.size) {
      msg.textContent = t('select.saving');
      setWorking(true);
      await Promise.race([Promise.allSettled([...pendingOutlines]), sleep(SAVE_OUTLINES_MS)]);
    }
    selector.stop();
    ar.end();
    // Where the outlines meet is a better middle than the guess from the tap, for processing.
    const met = meet.point();
    if (room.arTarget && met) room.arTarget = { ...room.arTarget, point: met };
    await saveRoom(room);
    onExit();
  };
  $(root, '[data-act=exit]').addEventListener('click', () => void exit());
  $(root, '[data-act=finish]').addEventListener('click', () => void exit());
  // The system can end the session too (the back button).
  void ar.ended.then(() => void exit());

  setChoosing(true);
  msg.textContent = t('select.loading');
  selector.ready.then(
    () => {
      mode = 'choosing';
      setWorking(false);
      msg.textContent = t('select.tap');
    },
    (error: unknown) => {
      // Without the outline the object cannot be told from the table: nothing can be scanned.
      console.warn('Object detection unavailable', error);
      setWorking(false);
      msg.textContent = t('arCapture.noDetection');
    },
  );

  /** A tap on the camera picture (not on a control) chooses the object under it and finds where it stands. */
  captureEl.addEventListener('click', (event) => void chooseAt(event));
  async function chooseAt(event: MouseEvent) {
    if (mode !== 'choosing' || selecting || !ar.cameraSize) return;
    if ((event.target as Element).closest('button, .cap-top, .cap-bottom, .backdrop')) return;
    selecting = true;
    startSelect.disabled = true;
    chosen = null;
    msg.textContent = t('select.finding');
    setWorking(true);
    try {
      const frame = await ar.grab(fitSize(ar.cameraSize, SELECT_SIDE));
      const size = { width: frame.width, height: frame.height };
      const rect = canvas.getBoundingClientRect();
      const point = screenToFrame(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        { width: rect.width, height: rect.height },
        size,
      );
      const bitmap = await bitmapOf(frame);
      try {
        // A small object far away is a few pixels of the picture: it is looked for in a close crop
        // round the tap first, and in the whole picture when the crop finds nothing or cuts it.
        const nearTap = cropAround({ ...point, w: 0, h: 0 }, size, 2, TAP_CROP);
        const tapped = await outlineNear(bitmap, size, nearTap, (outline) =>
          selectAt(point, size, outline, AR_MASK_SIDE),
        );
        if (!tapped) {
          msg.textContent = t('select.none');
          return;
        }
        msg.textContent = t('arCapture.locating');
        const found = await locate(frame.place, tapped);
        if (!found) {
          msg.textContent = t('arCapture.noSurface');
          return;
        }
        // Outline it again from the tap and the points where it stands, to take in all its faces.
        const points = [point, ...prompts(frame.place, found)];
        const selection =
          (await outlineNear(bitmap, size, cropAround(tapped.target.box, size), (outline) =>
            selectParts(points, size, outline, AR_MASK_SIDE),
          )) ?? tapped;
        chosen = { selection, frame: size, target: found };
      } finally {
        bitmap.close();
      }
      msg.textContent = t('select.confirm');
      startSelect.disabled = false;
    } catch (error) {
      console.warn('Could not find the object', error);
      msg.textContent = t('select.none');
    } finally {
      selecting = false;
      setWorking(false);
    }
  }

  /**
   * Where the object stands: the table just in front of its base, then a point inside it on the ray
   * through its outline. When no surface shows there, the surface behind the outline's middle.
   */
  async function locate(place: ArPlace, selection: Selection): Promise<ArTarget | null> {
    const through = worldRay(place, selection.anchor.x, selection.anchor.y);
    const below = belowBox(selection.target.box);
    const floor = await ar.hitTest(worldRay(place, below.x, below.y));
    if (floor && floor[1] < through.origin[1]) {
      const front = objectPoint(through, floor);
      return {
        point: middleGuess(place, front, selection.target.box.w, floor[1]),
        floorY: floor[1],
        width: widthAt(place, front, selection.target.box.w),
      };
    }
    const behind = await ar.hitTest(through);
    return behind ? { point: behind, floorY: null } : null;
  }

  /** Where the object's prompt points show in a picture taken from `place`. */
  function prompts(place: ArPlace, object: ArTarget, at = object.point): NormPoint[] {
    return promptPoints(at, object.floorY).flatMap((p) => projectPoint(place, p) ?? []);
  }

  startSelect.addEventListener('click', () => {
    if (!chosen) return;
    target = chosen.target;
    lastBox = chosen.selection.target.box;
    room.arTarget = target;
    chosen = null;
    mode = 'capturing';
    setChoosing(false);
    void saveRoom(room);
    updateHud();
  });

  nextButton.addEventListener('click', () => {
    spotIndex++;
    ring = null; // the next ring starts wherever the user stands
    updateHud();
  });
  $(root, '[data-act=shoot]').addEventListener('click', () => {
    if (mode === 'capturing') void shoot(false, null);
  });

  async function shoot(auto: boolean, sharpness: number | null) {
    if (busy || !target) return;
    busy = true;
    const id = uid();
    try {
      const frame = await ar.grab();
      const where = round(frame.place)!;
      const blob = await toJpeg(frame);
      await addShot({
        id,
        roomId: room.id,
        blob,
        width: frame.width,
        height: frame.height,
        takenAt: Date.now(),
        headingDeg: where.headingDeg,
        pitchDeg: where.pitchDeg,
        spot: spotIndex,
        sharpness: sharpness ?? analyzeFrame(frame),
        stepsSinceLast: 0,
        auto,
        ar: frame.place,
        source: 'ar',
      });
      outlineShot(id, blob, frame);
      ring?.markShot(where.headingDeg);
      lastShotAt = performance.now();
      flash.classList.remove('on');
      void flash.offsetWidth; // restart the CSS animation
      flash.classList.add('on');
      navigator.vibrate?.(30);
    } catch (error) {
      console.error('Could not save the photo', error);
    } finally {
      busy = false;
    }
  }

  const analyzeFrame = (frame: ArFrame) => analyzePixels(frame.pixels, frame.width, frame.height).sharpness;

  /** Outlines the object in a photo just stored, in the background, pointed where its middle shows. */
  function outlineShot(id: string, blob: Blob, frame: ArFrame) {
    const at = middle();
    if (!target || !at) return;
    const size = { width: frame.width, height: frame.height };
    const points = prompts(frame.place, target, at);
    const width = target.width ?? null;
    // An outline that cannot be the object (a square of a patterned table) is no outline.
    const find = async (outline: OutlineAt) => {
      const found = await selectParts(points, size, outline, AR_MASK_SIDE);
      return found && plausibleOutline(frame.place, at, width, found.target.box, size) ? found : null;
    };
    // Crop round where the object should show, from its middle and width, else where it was last.
    const expected = width != null ? expectedBox(frame.place, at, width, size) : lastBox;
    const job = (expected ? outlineNear(blob, size, cropAround(expected, size), find) : find(selector.over(blob)))
      .then(async (found) => {
        if (!found) return;
        const { x, y, box } = found.target;
        lastBox = box;
        meet.add(worldRay(frame.place, x, y));
        await setShotMask(id, { x, y, box: { ...box } }, new Blob([encodeMaskPng(found.mask)], { type: 'image/png' }));
      })
      .catch((error: unknown) => console.warn('Could not outline the object in a photo', error));
    pendingOutlines.add(job);
    void job.finally(() => pendingOutlines.delete(job));
  }

  /**
   * Outlines the object with `find`, first over a close crop of the picture (the outline model
   * then sees a small object large), then over the whole picture when the crop missed it or cut it.
   */
  async function outlineNear(
    source: ImageBitmap | Blob,
    size: Size,
    crop: NormRect,
    find: (outline: OutlineAt) => Promise<Selection | null>,
  ): Promise<Selection | null> {
    const picture = await createImageBitmap(
      source,
      Math.round(crop.x * size.width),
      Math.round(crop.y * size.height),
      Math.round(crop.w * size.width),
      Math.round(crop.h * size.height),
    );
    try {
      const found = await find(inCrop(selector.over(picture), crop));
      if (found && !cutByCrop(found.target.box, crop)) return found;
    } finally {
      picture.close();
    }
    return find(selector.over(source));
  }

  function updateHud() {
    segs.innerHTML = Array.from(
      { length: profile.rings.length },
      (_, i) => `<span class="${i < spotIndex ? 'seg-done' : i === spotIndex ? 'seg-now' : ''}"></span>`,
    ).join('');
    const plan = currentRing();
    spotLabel.textContent = t('capture.ring', { ring: spotIndex + 1, total: profile.rings.length });
    passHint.textContent = t(`ring.${plan.id}`);
    dotsEl.textContent = t('capture.dots', { done: ring?.doneCount ?? 0, total: plan.slots });
    bar.style.width = `${Math.round((ring?.progress() ?? 0) * 100)}%`;
    const hasNext = spotIndex + 1 < profile.rings.length;
    nextButton.disabled = !hasNext || !ring || ring.progress() < 0.5;
    nextButton.classList.toggle('highlight', hasNext && !!ring && ring.doneCount >= plan.minShots);
    if (ring?.complete && !celebrated.has(spotIndex)) celebrate(ring.doneCount);
  }

  /** Shown once when a ring has all its photos, inside the AR view (the page is hidden behind it). */
  function celebrate(count: number) {
    celebrated.add(spotIndex);
    paused = true;
    navigator.vibrate?.([40, 60, 40]);
    const n = spotIndex + 1;
    const hasNext = n < profile.rings.length;
    const title = hasNext ? t('capture.ringDone', { n }) : t('capture.allDone');
    const { sheet, close } = openSheet(
      `<div class="sheet-form">
        <div class="done-head"><span class="done-mark">${icons.check()}</span>
          <span><h2>${title}</h2><span class="muted">${t('capture.doneSummaryRing', { count })}</span></span></div>
        ${
          hasNext
            ? `<div class="card row-card"><span class="grow"><strong>${t('capture.nextRingIs', { n: n + 1 })}</strong><span class="muted small">${t(`ring.${profile.rings[n].id}`)}</span></span></div>`
            : ''
        }
        <div class="actions">
          ${
            hasNext
              ? `<button class="primary" data-act="go">${t('capture.goRing', { n: n + 1 })}</button>`
              : `<button class="primary" data-act="done">${t('capture.finish')}</button>`
          }
          <div class="actions-row">
            <button class="secondary" data-act="cancel">${t('capture.keepHere')}</button>
            ${hasNext ? `<button class="secondary" data-act="done">${t('capture.finishForNow')}</button>` : ''}
          </div>
        </div>
      </div>`,
      title,
      () => (paused = false),
      captureEl,
    );
    sheet.querySelector('[data-act=go]')?.addEventListener('click', () => (close(), nextButton.click()));
    sheet.querySelectorAll('[data-act=done]').forEach((b) => b.addEventListener('click', () => (close(), void exit())));
  }

  async function decisionTick() {
    while (running) {
      if (mode === 'capturing' && target && !paused && !busy) {
        try {
          await decide(target);
        } catch (error) {
          console.warn('Could not check the camera picture', error);
        }
      }
      await sleep(DECISION_MS);
    }
  }

  async function decide(object: ArTarget) {
    const now = ar.now;
    // A small picture of the same frame as the pose, for sharpness and light.
    const thumb = now ? await ar.grab({ width: THUMB_W, height: THUMB_H }) : null;
    const place = thumb?.place ?? null;
    const where = place ? round(place) : null;
    if (!ring && where) ring = new OrbitRingProgress(currentRing(), where.headingDeg);
    const rate = place && previous ? turnRate(previous.place, place, (performance.now() - previous.time) / 1000) : 0;
    previous = place ? { place, time: performance.now() } : null;
    const decision = decideAr({
      frame: thumb ? analyzePixels(thumb.pixels, thumb.width, thumb.height) : { sharpness: 0, texture: 0, clipped: 0 },
      rotationRateDps: rate,
      msSinceLastShot: performance.now() - lastShotAt,
      ring: currentRing(),
      aim: ring && where ? ring.nearestPending(where.headingDeg) : null,
      isLastRing: spotIndex + 1 >= profile.rings.length,
      target: place ? targetInView(place, object.point) : null,
      pitchDeg: where?.pitchDeg ?? null,
      fill: place && object.width ? fillShare(place, middle() ?? object.point, object.width) : null,
    });
    if (!running || paused) return;
    msg.textContent = t(decision.message);
    arrowEl.className = decision.arrow ? `arrow ${decision.arrow}` : 'arrow';
    aligned = decision.shoot || decision.message === 'guide.shooting';
    updateHud();
    if (decision.shoot) await shoot(true, null);
  }

  ar.onFrame = () => {
    const where = ar.now ? round(ar.now.place) : null;
    const outline = mode === 'choosing' && chosen ? { mask: chosen.selection.mask, frame: chosen.frame } : null;
    drawOverlay(
      canvas,
      null,
      { headingDeg: where?.headingDeg ?? null, pitchDeg: where?.pitchDeg ?? null },
      aligned,
      ring,
      outline,
    );
  };

  updateHud();
  void decisionTick();
}

/** Asks before deleting the photos of an earlier AR capture. */
export function confirmStartOver(): Promise<boolean> {
  return new Promise((resolve) => {
    const title = t('arCapture.startOver.title');
    let answered = false;
    const { sheet, close } = openSheet(
      `<div class="sheet-form">
        <h2>${title}</h2>
        <p class="muted">${t('arCapture.startOver.body')}</p>
        <div class="actions">
          <button class="primary" data-act="go">${t('arCapture.startOver.go')}</button>
          <button class="secondary" data-act="cancel">${t('common.cancel')}</button>
        </div>
      </div>`,
      title,
      () => !answered && resolve(false),
    );
    // The tap on "start" must open the AR session: it is the user gesture the browser asks for.
    sheet.querySelector('[data-act=go]')!.addEventListener('click', () => {
      answered = true;
      close();
      resolve(true);
    });
  });
}

export function showFailure(root: HTMLElement, text: string, onExit: () => void) {
  root.innerHTML = `<div class="coach">
      <main class="content"><p class="coach-text">${text}</p></main>
      <div class="bottom-action"><button class="primary" data-act="back">${t('common.close')}</button></div>
    </div>`;
  $(root, '[data-act=back]').addEventListener('click', onExit);
}

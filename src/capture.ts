import { lockAtFirstPhoto, usePhotoMode, type LockCapabilities, type LockSettings } from './camera-lock';
import type { PhotoSource } from './photo-camera';
import { addShot, listShots, saveRoom, setShotMask, setShotMat, uid, type Room, type Shot } from './db';
import { analyze, type FrameStats } from './quality';
import { createSensors } from './sensors';
import { Spot } from './spots';
import { decide, type Arrow, type GuidanceDecision } from './guidance';
import { decidePath, facingError } from './path';
import { decideMat, decideOrbit, matTurnRate, OrbitRingProgress, type MatFix, type MatHeading } from './orbit';
import { MatTracker } from './mat';
import { MatFinder, PHOTO_SIDE, PREVIEW_SIDE } from './mat-client';
import { kindOf, profileOf, type HandTurn, type OrbitRing, type PathPass } from './kinds';
import { APPEARANCE_SIDE, appearance, appearanceChange, decideHand } from './hand';
import { angleDiff } from './sensors';
import { drawOverlay } from './overlay';
import { t, type MessageKey } from './i18n';
import { $ } from './html';
import { icons, openSheet, spinner, toast } from './ui';
import { encodeMaskPng } from './png';
import {
  fitSize,
  follow,
  hintBoxes,
  offCenter,
  screenToFrame,
  selectAt,
  SHOT_MASK_SIDE,
  TargetTracker,
  type NormRect,
  type Selection,
  type Size,
  type Target,
} from './selection';
import { Selector } from './selector';
import { toGrey } from './features';
import type { Mask } from './hull';
import { resizeMask } from './segment';
import { objectDetails, textureVerdict, TEXTURE_SIDE } from './texture';
import { showCoach } from './views/coach';
import { resumeStep } from './status';
import { openArWalk } from './views/ar-walk';
import { openArCapture } from './views/ar-capture';

/**
 * Guided capture screen. Three patterns, chosen by the kind of capture (`kinds.ts`):
 *   - sphere: photosphere at several places; wires the current place (`Spot`) to `decide()`.
 *   - path:   walking passes (stairs, facades); one photo per step, via `decidePath()`.
 *   - orbit:  rings around one object at three heights; wires the ring (`OrbitRingProgress`)
 *             to `decideOrbit()`. First the user taps the object to scan; the app outlines it,
 *             follows it while they walk, and keeps its outline with every photo (`selection.ts`).
 *   - hand:   a small object turned in the hand in front of a still phone, in three turns; the
 *             object is chosen and followed the same way, and `decideHand()` shoots when it has
 *             turned enough.
 *   - mat:    the orbit's rings round an object standing on the printed scan mat; where the
 *             camera is comes from the mat's markers in the preview (`MatTracker`), and every
 *             photo is searched for them in the background (`MatFinder`) for processing.
 *   - ar:     the orbit's rings with the phone's AR tracking; a screen of its own
 *             (`views/ar-capture.ts`), because the camera belongs to the AR session.
 * Stores every photo locally and draws the AR overlay.
 */

const DECISION_MS = 150;
/** Pause between two looks for the chosen object in the preview. */
const TRACK_MS = 120;
/** Pause between looks for objects to suggest before the tap. */
const HINT_MS = 250;
/** Pause between looks for the scan mat in the preview. */
const MAT_MS = 150;
/** A sighting of the mat older than this no longer says where the camera is. */
const MAT_STALE_MS = 700;
/** Longest wait, when leaving, for the outlines of the last photos. */
const SAVE_OUTLINES_MS = 30_000;

/**
 * Choosing the object (orbit and hand patterns): `loading` the model, the user is `choosing`, the
 * object is being `tracking`ed, or `off` (another pattern, skipped, or the model is unavailable).
 */
type SelectMode = 'loading' | 'choosing' | 'tracking' | 'off';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What is kept with a photo of where the object was (its share of the frame is not needed). */
const shotTarget = ({ x, y, box }: Target): NonNullable<Shot['target']> => ({ x, y, box: { ...box } });

interface ImageCaptureLike {
  takePhoto(): Promise<Blob>;
}

export async function openCapture(root: HTMLElement, room: Room, onExit: () => void) {
  const kind = kindOf(room);
  const profile = profileOf(room);
  if (profile.pattern === 'ar') return openArCapture(root, room, onExit);
  if (profile.pattern === 'walk') return openArWalk(root, room, onExit);
  const isPath = profile.pattern === 'path';
  const isOrbit = profile.pattern === 'orbit';
  const isHand = profile.pattern === 'hand';
  const isMat = profile.pattern === 'mat';
  /** Rings round the object: walking with the compass, or on the scan mat. */
  const hasRings = isOrbit || isMat;
  const plannedSteps = isPath
    ? profile.passes.length
    : hasRings
      ? profile.rings.length
      : isHand
        ? profile.turns.length
        : profile.recommendedSpots;
  /** What one step of the plan is called in the texts: a place, a pass, a ring or a turn. */
  const unit = isPath ? 'pass' : hasRings ? 'ring' : isHand ? 'turn' : 'place';
  /**
   * Whether the user chooses the object by tapping it: required in the hand (see `hand.ts`) and
   * on the mat, where the processing would otherwise take the printed sheet for the object.
   */
  const choosesObject = hasRings || isHand;
  const mustChoose = isHand || isMat;
  /** Ring hints name the heights differently on the mat. */
  const ringText = (id: OrbitRing['id']) => t(isMat ? `matRing.${id}` : `ring.${id}`);
  const sensors = createSensors();
  const existing = await listShots(room.id);

  // The coach screen's button is the user gesture that sensor permission (iOS) and the camera need.
  await showCoach(root, room, () =>
    sensors.start().catch((error: unknown) => console.warn('Motion sensors unavailable', error)),
  );

  root.innerHTML = `
    <div class="capture">
      <video playsinline muted autoplay></video>
      <canvas class="overlay"></canvas>
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip"><span class="spot-label"></span><span class="segs" aria-hidden="true"></span></span>
        <span class="round-spacer"></span>
      </div>
      <div class="guide" role="status"><span class="arrow"></span>${spinner()}<span class="msg">${t('capture.starting')}</span></div>
      <div class="cap-bottom">
        <div class="select-bar" hidden>
          ${mustChoose ? '' : `<button class="cap-button wide" data-act="skip-select">${t('select.skip')}</button>`}
          <button class="cap-button wide highlight" data-act="start-select" disabled>${t('select.start')}</button>
        </div>
        <div class="pass-hint" ${isPath || hasRings || isHand ? '' : 'hidden'}></div>
        <div class="progress-row"><div class="progress"><div class="bar"></div></div><span class="dots"></span></div>
        <div class="controls">
          <button class="cap-button" data-act="finish">${t('capture.finish')}</button>
          <button class="shutter" data-act="shoot" aria-label="${t('capture.shoot')}"></button>
          <button class="cap-button" data-act="next" disabled>${t(isPath ? 'capture.nextPass' : hasRings ? 'capture.nextRing' : isHand ? 'capture.nextTurn' : 'capture.nextSpot')}</button>
        </div>
      </div>
      <div class="flash"></div>
    </div>`;

  const video = $<HTMLVideoElement>(root, 'video');
  const overlay = $<HTMLCanvasElement>(root, '.overlay');
  const msg = $(root, '.msg');
  const working = $(root, '.guide .spinner');
  /** Shows the spinner next to the guide text while the app waits (camera, model, saving). */
  const setWorking = (on: boolean) => working.classList.toggle('hidden', !on);
  const arrowEl = $(root, '.arrow');
  const spotLabel = $(root, '.spot-label');
  const segs = $(root, '.segs');
  const bar = $(root, '.bar');
  const dotsEl = $(root, '.dots');
  const flash = $(root, '.flash');
  const nextButton = $<HTMLButtonElement>(root, '[data-act=next]');
  const passHint = $(root, '.pass-hint');
  const captureEl = $(root, '.capture');
  const selectBar = $(root, '.select-bar');
  const startSelect = $<HTMLButtonElement>(root, '[data-act=start-select]');

  // Resuming always starts a new place after the ones already captured.
  /** Photos already taken per place, pass, ring or turn (index = `Shot.spot`). */
  const shotsAt = (spot: number) => existing.filter((s) => s.spot === spot).length;
  let spotIndex = resumeStep(
    { ...room, kind },
    Array.from({ length: existing.length ? Math.max(...existing.map((s) => s.spot)) + 1 : 0 }, (_, i) => shotsAt(i)),
  );
  let spot: Spot | null = null;
  let ring: OrbitRingProgress | null = null;
  // Path pattern: the facing reference is the heading of the very first photo of the space.
  let referenceHeading: number | null = existing.find((s) => s.headingDeg != null)?.headingDeg ?? null;
  let headingAtLastShot: number | null = null;
  /** Photos in the current pass or turn, counting those taken before the capture was opened again. */
  let shotsInPass = shotsAt(spotIndex);
  let stream: MediaStream | null = null;
  let lastShotAt = -Infinity;
  let stepsAtLastShot = 0;
  let aligned = false;
  let busy = false;
  let running = true;
  /** While the "place done" sheet is open, nothing is shot automatically. */
  let paused = false;
  /** Places or passes whose "done" sheet was already shown. */
  const celebrated = new Set<number>();

  let selectMode: SelectMode = choosesObject ? 'loading' : 'off';
  /** Hand pattern: the object's picture at the last photo and at the previous look. */
  let lookAtShot: Float32Array | null = null;
  let previousLook: Float32Array | null = null;
  let selector: Selector | null = null;
  /** The object under the user's last tap, until they confirm it. */
  let chosen: Selection | null = null;
  let tracker: TargetTracker | null = null;
  /** Latest outline of the object on screen. */
  let outline: { mask: Selection['mask']; frame: Size } | null = null;
  /** Common objects the detector found in the preview, shown until the user taps one. */
  let hints: { boxes: NormRect[]; frame: Size } | null = null;
  /** A tap is being turned into a selection. */
  let selecting = false;
  /** Each tracking loop has a number; starting a new one ends the old one. */
  let trackRun = 0;
  /** Outlines and mat markers of photos already taken, still being computed. */
  const pendingOutlines = new Set<Promise<void>>();
  /** Scan mat: the markers' worker, the camera's place round the mat, and when it was last seen. */
  const matFinder = isMat ? new MatFinder() : null;
  const matTracker = new MatTracker();
  /** Markers read in the last preview frame searched. */
  let matSeen = 0;
  let matLooping = false;
  let matFix: (MatFix & { at: number }) | null = null;
  /** Recent places round the mat, to tell how fast it turns. */
  let matHeadings: MatHeading[] = [];
  const currentMat = (): MatFix | null => (matFix && performance.now() - matFix.at < MAT_STALE_MS ? matFix : null);
  /** Where the camera is looking from, for the ring map and its slots: the mat's or the compass's. */
  const ringHeading = (): number | null => (isMat ? (currentMat()?.headingDeg ?? null) : sensors.state.headingDeg);

  const exit = async () => {
    running = false;
    sensors.stop();
    stream?.getTracks().forEach((track) => track.stop());
    if (pendingOutlines.size) {
      msg.textContent = t('select.saving');
      setWorking(true);
      await Promise.race([Promise.allSettled([...pendingOutlines]), sleep(SAVE_OUTLINES_MS)]);
    }
    selector?.stop();
    matFinder?.stop();
    await saveRoom(room); // stamps updatedAt for "continue where you left off"
    onExit();
  };
  $(root, '[data-act=exit]').addEventListener('click', () => void exit());
  $(root, '[data-act=finish]').addEventListener('click', () => void exit());

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false,
    });
  } catch (error) {
    console.error('getUserMedia failed', error);
    msg.textContent = t('capture.noCamera');
    setWorking(false);
    return;
  }
  video.srcObject = stream;
  await video.play();
  setWorking(false);

  const ImageCaptureCtor = (window as unknown as { ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike })
    .ImageCapture;
  const imageCapture = ImageCaptureCtor ? new ImageCaptureCtor(stream.getVideoTracks()[0]) : null;
  /** One photo size per scan: once a photo comes from the video, the rest do too (`camera-lock.ts`). */
  let photoMode = usePhotoMode(
    !!imageCapture,
    existing.map((s) => s.source),
  );
  /** Focus and white balance are locked at the first photo of this visit (`lockAtFirstPhoto`). */
  let locked = false;

  const frameSize = (): Size => ({ width: video.videoWidth, height: video.videoHeight });

  function setChoosing(on: boolean) {
    captureEl.classList.toggle('choosing', on);
    selectBar.hidden = !on;
  }

  function stopSelecting() {
    selectMode = 'off';
    chosen = null;
    tracker = null;
    outline = null;
    hints = null;
    trackRun++;
    selector?.stop();
    selector = null;
    setChoosing(false);
  }

  if (choosesObject) {
    selector = new Selector({ hand: isHand });
    setChoosing(true);
    msg.textContent = t('select.loading');
    setWorking(true);
    selector.ready.then(
      () => {
        if (selectMode !== 'loading') return;
        selectMode = 'choosing';
        setWorking(false);
        msg.textContent = t('select.tap');
        void hintLoop();
        // On the mat, follow the camera from the start, so the squares it reads show at once.
        if (isMat && !matLooping) void matLoop();
      },
      (error: unknown) => {
        console.warn('Object detection unavailable', error);
        setWorking(false);
        if (selectMode === 'off') return;
        stopSelecting();
        // In the hand the object cannot be scanned without its outline: say so and shoot nothing.
        toast(t(isHand ? 'hand.needsObject' : 'select.unavailable'), true);
        if (isMat) void matLoop();
      },
    );
  }

  /** A tap on the preview chooses the object under it (again, if one was already chosen). */
  video.addEventListener('click', (event) => void chooseAt(event));
  async function chooseAt(event: MouseEvent) {
    if (!selector || selecting || video.readyState < 2) return;
    if (selectMode !== 'choosing' && selectMode !== 'tracking') return;
    selecting = true;
    if (selectMode === 'tracking') {
      selectMode = 'choosing';
      tracker = null;
      trackRun++;
      setChoosing(true);
    }
    const rect = video.getBoundingClientRect();
    const frame = frameSize();
    const point = screenToFrame(
      { x: event.clientX - rect.left, y: event.clientY - rect.top },
      { width: rect.width, height: rect.height },
      frame,
    );
    msg.textContent = t('select.finding');
    setWorking(true);
    startSelect.disabled = true;
    const bitmap = await createImageBitmap(video);
    try {
      chosen = await selectAt(point, frame, selector.over(bitmap));
    } catch (error) {
      console.warn('Could not find the object', error);
      chosen = null;
    } finally {
      bitmap.close();
      selecting = false;
      setWorking(false);
    }
    if (selectMode !== 'choosing') return; // skipped meanwhile
    outline = chosen ? { mask: chosen.mask, frame } : null;
    if (chosen) hints = null;
    msg.textContent = t(chosen ? 'select.confirm' : 'select.none');
    startSelect.disabled = !chosen;
  }

  startSelect.addEventListener('click', () => {
    if (!chosen) return;
    tracker = new TargetTracker(chosen);
    hints = null;
    selectMode = 'tracking';
    setChoosing(false);
    void trackLoop(++trackRun);
    if (isMat && !matLooping) void matLoop();
  });
  root.querySelector('[data-act=skip-select]')?.addEventListener('click', stopSelecting);

  /**
   * While the user has not chosen yet, marks the common objects the detector sees, so they know
   * what they can tap. Stops once an object is chosen (its outline is shown instead).
   */
  async function hintLoop() {
    while (running && selectMode === 'choosing') {
      if (!paused && selector && !selector.busy && !selecting && !chosen && video.readyState >= 2) {
        const frame = frameSize();
        try {
          const boxes = hintBoxes(await selector.detect(await createImageBitmap(video)));
          if (selectMode === 'choosing' && !chosen) hints = { boxes, frame };
        } catch (error) {
          console.warn('Could not look for objects', error);
        }
      }
      await sleep(HINT_MS);
    }
    if (selectMode !== 'choosing') hints = null;
  }

  /** Follows the chosen object in the preview, so the outline moves with it and a lost object is noticed. */
  async function trackLoop(run: number) {
    const current = () => running && run === trackRun && selectMode === 'tracking';
    while (current()) {
      if (!paused && selector && tracker && !selector.busy && video.readyState >= 2) {
        const frame = frameSize();
        const bitmap = await createImageBitmap(video);
        try {
          const found = await follow(tracker.last, frame, selector.over(bitmap));
          if (!current()) break;
          tracker.update(found);
          if (found) outline = { mask: found.mask, frame };
          else if (tracker.lost) outline = null;
        } catch (error) {
          console.warn('Could not follow the object', error);
        } finally {
          bitmap.close();
        }
      }
      await sleep(TRACK_MS);
    }
  }

  /** Scan mat: looks for the mat's markers in the preview, to know where the camera is round it. */
  async function matLoop() {
    matLooping = true;
    while (running && matFinder) {
      if (!paused && !matFinder.busy && video.readyState >= 2) {
        try {
          const found = await matFinder.find(await createImageBitmap(video), PREVIEW_SIDE);
          matSeen = found.sightings.length;
          const at = matTracker.update(found);
          if (at) {
            const now = { headingDeg: at.headingDeg, at: performance.now() };
            // How fast the mat turns (or the phone goes round it): the phone's sensors miss a turning mat.
            const rate = matTurnRate(matHeadings, now);
            matHeadings = rate.recent;
            matFix = { ...now, pitchDeg: at.pitchDeg, turnDps: rate.turnDps };
          }
        } catch (error) {
          console.warn('Could not look for the scan mat', error);
        }
      }
      await sleep(MAT_MS);
    }
  }

  /** Scan mat: finds the markers in a photo just stored, in the background, and keeps them with it. */
  function findMatInShot(id: string, blob: Blob) {
    if (!matFinder) return;
    const job = matFinder
      .find(blob, PHOTO_SIDE)
      .then(async (found) => void (await setShotMat(id, found.sightings)))
      .catch((error: unknown) => console.warn('Could not find the scan mat in a photo', error));
    pendingOutlines.add(job);
    void job.finally(() => pendingOutlines.delete(job));
  }

  /** Outlines the chosen object in a photo just stored, in the background, and keeps it with the photo. */
  function outlineShot(id: string, blob: Blob, size: Size, last: TargetTracker['last']) {
    if (!selector) return;
    const job = follow(last, size, selector.over(blob), SHOT_MASK_SIDE)
      .then(async (found) => {
        if (!found) return;
        await setShotMask(id, shotTarget(found.target), new Blob([encodeMaskPng(found.mask)], { type: 'image/png' }));
        if (isHand) await checkTexture(blob, found.mask);
      })
      .catch((error: unknown) => console.warn('Could not outline the object in a photo', error));
    pendingOutlines.add(job);
    void job.finally(() => pendingOutlines.delete(job));
  }

  /** In the hand: details found on the object in the first photos, to warn early about a plain one. */
  const textureDetails: number[] = [];
  let textureWarned = false;
  async function checkTexture(blob: Blob, mask: Mask) {
    if (textureWarned || textureVerdict(textureDetails)) return;
    const bitmap = await createImageBitmap(blob);
    const size = fitSize({ width: bitmap.width, height: bitmap.height }, TEXTURE_SIDE);
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close();
    const grey = toGrey(context.getImageData(0, 0, size.width, size.height).data, size.width, size.height);
    textureDetails.push(objectDetails(grey, resizeMask(mask, size.width, size.height)));
    if (textureVerdict(textureDetails) === 'plain' && running) warnPlain();
  }

  /** The object has too few details to follow it turning in the hand: say so now, not after the last photo. */
  function warnPlain() {
    textureWarned = true;
    paused = true;
    navigator.vibrate?.(80);
    const title = t('hand.plain.title');
    const { sheet, close } = openSheet(
      `<div class="sheet-form">
        <h2>${title}</h2>
        <p class="muted">${t('hand.plain.body')}</p>
        <div class="actions">
          <button class="primary" data-act="done">${t('hand.plain.stop')}</button>
          <button class="secondary" data-act="cancel">${t('hand.plain.keep')}</button>
        </div>
      </div>`,
      title,
      () => (paused = false),
    );
    sheet.querySelector('[data-act=done]')?.addEventListener('click', () => (close(), void exit()));
  }

  const goNext = () => {
    spotIndex++;
    spot = null; // the next place starts facing wherever the user looks first
    ring = null; // the next ring starts wherever the user stands
    shotsInPass = 0;
    lookAtShot = null; // the object is held another way up: the first photo of the turn is free
    stepsAtLastShot = sensors.state.steps;
    updateHud();
  };
  nextButton.addEventListener('click', goNext);

  /** Bottom sheet shown once when a place or pass has enough photos. */
  function celebrate(count: number) {
    celebrated.add(spotIndex);
    paused = true;
    navigator.vibrate?.([40, 60, 40]);
    const n = spotIndex + 1;
    const hasNext = n < plannedSteps;
    const canAddMore = unit === 'place'; // extra photosphere places help; passes, rings and turns are a fixed plan
    const title = hasNext ? t(`capture.${unit}Done`, { n }) : t('capture.allDone');
    const nextCard = (heading: string, hint: string) =>
      `<div class="card row-card"><span class="grow"><strong>${heading}</strong><span class="muted small">${hint}</span></span></div>`;
    const walk =
      hasNext && unit === 'place'
        ? nextCard(t('capture.walkTo', { n: n + 1 }), t('capture.walkTo.hint'))
        : hasNext && unit === 'ring'
          ? nextCard(t('capture.nextRingIs', { n: n + 1 }), ringText(profile.rings[n].id))
          : hasNext && unit === 'turn'
            ? nextCard(t('capture.nextTurnIs', { n: n + 1 }), t(`turn.${profile.turns[n].id}`))
            : !hasNext && canAddMore
              ? `<p class="muted">${t('capture.allDone.hint')}</p>`
              : '';
    const primary = hasNext
      ? `<button class="primary" data-act="go">${t(`capture.go${unit === 'place' ? 'Place' : unit === 'pass' ? 'Pass' : unit === 'ring' ? 'Ring' : 'Turn'}`, { n: n + 1 })}</button>`
      : `<button class="primary" data-act="done">${t('capture.finish')}</button>`;
    const { sheet, close } = openSheet(
      `<div class="sheet-form">
        <div class="done-head"><span class="done-mark">${icons.check()}</span>
          <span><h2>${title}</h2><span class="muted">${t(unit === 'pass' ? 'capture.doneSummaryPass' : unit === 'ring' ? 'capture.doneSummaryRing' : unit === 'turn' ? 'capture.doneSummaryTurn' : 'capture.doneSummary', { count })}</span></span></div>
        ${walk}
        <div class="actions">
          ${primary}
          <div class="actions-row">
            <button class="secondary" data-act="cancel">${t('capture.keepHere')}</button>
            ${
              hasNext
                ? `<button class="secondary" data-act="done">${t('capture.finishForNow')}</button>`
                : canAddMore
                  ? `<button class="secondary" data-act="go">${t('capture.nextSpot')}</button>`
                  : ''
            }
          </div>
        </div>
      </div>`,
      title,
      () => (paused = false),
    );
    sheet.querySelectorAll('[data-act=go]').forEach((b) => b.addEventListener('click', () => (close(), goNext())));
    sheet.querySelectorAll('[data-act=done]').forEach((b) => b.addEventListener('click', () => (close(), void exit())));
  }

  $(root, '[data-act=shoot]').addEventListener('click', () => {
    if (isHand) lookAtShot = lookAtObject() ?? lookAtShot;
    void shoot(false, null);
  });

  /** Locks focus (objects) and white balance where the camera allows it, so the photos stay alike. */
  async function lockCamera() {
    if (locked) return;
    locked = true;
    const track = stream?.getVideoTracks()[0];
    if (!track?.getCapabilities) return;
    const lock = lockAtFirstPhoto(
      profile.pattern,
      track.getCapabilities() as LockCapabilities,
      track.getSettings() as LockSettings,
    );
    if (!Object.keys(lock).length) return;
    try {
      await track.applyConstraints({ advanced: [lock as MediaTrackConstraintSet] });
    } catch (error) {
      console.warn('Could not lock the camera settings', error);
    }
  }

  /**
   * Full-resolution photo via ImageCapture when available, otherwise the current video frame.
   * If photo mode fails once, the rest of the scan uses video frames, so all photos share one size.
   */
  async function grabFullResolution(): Promise<{ blob: Blob; width: number; height: number; source: PhotoSource }> {
    if (imageCapture && photoMode) {
      try {
        const blob = await imageCapture.takePhoto();
        const bitmap = await createImageBitmap(blob);
        const result = { blob, width: bitmap.width, height: bitmap.height, source: 'photo' as const };
        bitmap.close();
        return result;
      } catch (error) {
        console.warn('takePhoto failed, using video frames for the rest of this scan', error);
        photoMode = false;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.95),
    );
    return { blob, width: canvas.width, height: canvas.height, source: 'video' };
  }

  async function shoot(auto: boolean, stats: FrameStats | null) {
    if (busy) return;
    busy = true;
    // Pose at the moment of the shot, before the slow full-resolution capture.
    const { headingDeg, pitchDeg, steps } = sensors.state;
    const placeRound = ringHeading();
    const tracked = selectMode === 'tracking' && tracker && !tracker.lost ? tracker.last : null;
    const id = uid();
    try {
      const frame = stats ?? analyze(video);
      const { blob, width, height, source } = await grabFullResolution();
      void lockCamera();
      await addShot({
        id,
        roomId: room.id,
        blob,
        width,
        height,
        source,
        takenAt: Date.now(),
        headingDeg,
        pitchDeg,
        spot: spotIndex,
        sharpness: frame.sharpness,
        stepsSinceLast: steps - stepsAtLastShot,
        auto,
        ...(tracked ? { target: shotTarget(tracked.target) } : {}),
      });
      if (tracked) outlineShot(id, blob, { width, height }, tracked);
      findMatInShot(id, blob);
      if (spot && headingDeg != null && pitchDeg != null) spot.markShot(headingDeg, pitchDeg);
      if (ring && placeRound != null) ring.markShot(placeRound);
      if (headingDeg != null) referenceHeading ??= headingDeg;
      headingAtLastShot = headingDeg;
      shotsInPass++;
      stepsAtLastShot = steps;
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

  function showArrow(arrow: Arrow) {
    arrowEl.className = arrow ? `arrow ${arrow}` : 'arrow';
  }

  /** Current pass of the path pattern; extra passes beyond the plan repeat the last one. */
  function currentPass(): PathPass {
    return profile.passes[Math.min(spotIndex, profile.passes.length - 1)];
  }

  /** Current turn of the hand pattern; extra turns beyond the plan repeat the last one. */
  function currentTurn(): HandTurn {
    return profile.turns[Math.min(spotIndex, profile.turns.length - 1)];
  }

  /** Current ring of the orbit pattern; extra rings beyond the plan repeat the last one. */
  function currentRing(): OrbitRing {
    return profile.rings[Math.min(spotIndex, profile.rings.length - 1)];
  }

  function updateHud() {
    segs.innerHTML = Array.from(
      { length: plannedSteps },
      (_, i) => `<span class="${i < spotIndex ? 'seg-done' : i === spotIndex ? 'seg-now' : ''}"></span>`,
    ).join('');
    if (isPath) {
      const pass = currentPass();
      spotLabel.textContent = t('capture.pass', { pass: spotIndex + 1, total: profile.passes.length });
      passHint.textContent = t(`pass.${kind}.${pass.id}` as MessageKey);
      dotsEl.textContent = t('capture.shots', { count: shotsInPass, min: pass.minShots });
      bar.style.width = `${Math.round(Math.min(1, shotsInPass / pass.minShots) * 100)}%`;
      const hasNext = spotIndex + 1 < profile.passes.length;
      nextButton.disabled = !hasNext || shotsInPass < pass.minShots / 2;
      nextButton.classList.toggle('highlight', hasNext && shotsInPass >= pass.minShots);
      if (shotsInPass >= pass.minShots && !celebrated.has(spotIndex)) celebrate(shotsInPass);
      return;
    }
    if (isHand) {
      const turn = currentTurn();
      spotLabel.textContent = t('capture.turn', { turn: spotIndex + 1, total: profile.turns.length });
      passHint.textContent = t(`turn.${turn.id}`);
      dotsEl.textContent = t('capture.shots', { count: shotsInPass, min: turn.minShots });
      bar.style.width = `${Math.round(Math.min(1, shotsInPass / turn.minShots) * 100)}%`;
      const hasNext = spotIndex + 1 < profile.turns.length;
      nextButton.disabled = !hasNext || shotsInPass < turn.minShots / 2;
      nextButton.classList.toggle('highlight', hasNext && shotsInPass >= turn.minShots);
      if (shotsInPass >= turn.minShots && !celebrated.has(spotIndex)) celebrate(shotsInPass);
      return;
    }
    if (hasRings) {
      const plan = currentRing();
      spotLabel.textContent = t('capture.ring', { ring: spotIndex + 1, total: profile.rings.length });
      passHint.textContent = ringText(plan.id);
      const dots = t('capture.dots', { done: ring?.doneCount ?? 0, total: plan.slots });
      // On the mat, say how many squares the camera reads, so a mat that is not seen is noticed.
      dotsEl.textContent = isMat ? `${dots} · ${t('capture.matSquares', { count: matSeen })}` : dots;
      bar.style.width = `${Math.round((ring?.progress() ?? 0) * 100)}%`;
      const hasNext = spotIndex + 1 < profile.rings.length;
      nextButton.disabled = !hasNext || !ring || ring.progress() < 0.5;
      nextButton.classList.toggle('highlight', hasNext && !!ring && ring.doneCount >= plan.minShots);
      if (ring?.complete && !celebrated.has(spotIndex)) celebrate(ring.doneCount);
      return;
    }
    spotLabel.textContent = t('capture.spot', { spot: spotIndex + 1, total: profile.recommendedSpots });
    const total = spot?.targets.length ?? 0;
    dotsEl.textContent = total ? t('capture.dots', { done: spot?.doneCount ?? 0, total }) : '';
    bar.style.width = `${Math.round((spot?.progress() ?? 0) * 100)}%`;
    nextButton.disabled = !spot || spot.progress() < 0.5;
    nextButton.classList.toggle('highlight', !!spot?.complete);
    if (spot?.complete && !celebrated.has(spotIndex)) celebrate(spot.doneCount);
  }

  function decideSphere(frame: FrameStats): GuidanceDecision {
    const s = sensors.state;
    if (!spot && s.headingDeg != null) spot = new Spot(spotIndex, s.headingDeg);
    const aim =
      spot && s.headingDeg != null && s.pitchDeg != null ? spot.nearestPending(s.headingDeg, s.pitchDeg) : null;
    const decision = decide({
      frame,
      sensorsAvailable: s.available,
      rotationRateDps: s.rotationRateDps,
      msSinceLastShot: performance.now() - lastShotAt,
      aim,
      spotsDone: spotIndex,
      recommendedSpots: profile.recommendedSpots,
    });
    aligned = !!aim && decision.message !== 'guide.aimDot';
    return decision;
  }

  function decideWalk(frame: FrameStats): GuidanceDecision {
    const s = sensors.state;
    const pass = currentPass();
    const facing =
      pass.facingOffsetDeg != null && s.headingDeg != null && referenceHeading != null
        ? facingError(s.headingDeg, referenceHeading, pass.facingOffsetDeg)
        : null;
    const decision = decidePath({
      frame,
      sensorsAvailable: s.available,
      rotationRateDps: s.rotationRateDps,
      msSinceLastShot: performance.now() - lastShotAt,
      shotsInPass,
      minShotsInPass: pass.minShots,
      isLastPass: spotIndex + 1 >= profile.passes.length,
      stepsSinceLast: s.steps - stepsAtLastShot,
      turnSinceLastDeg:
        s.headingDeg != null && headingAtLastShot != null ? angleDiff(s.headingDeg, headingAtLastShot) : 0,
      facingErrorDeg: facing,
    });
    aligned = decision.shoot || decision.message === 'guide.shooting';
    return decision;
  }

  function decideRing(frame: FrameStats): GuidanceDecision {
    const s = sensors.state;
    const heading = ringHeading();
    if (!ring && heading != null) ring = new OrbitRingProgress(currentRing(), heading);
    const aim = ring && heading != null ? ring.nearestPending(heading) : null;
    const common = {
      frame,
      rotationRateDps: s.rotationRateDps,
      msSinceLastShot: performance.now() - lastShotAt,
      ring: currentRing(),
      aim,
      isLastRing: spotIndex + 1 >= profile.rings.length,
      target:
        selectMode === 'tracking' && tracker ? { lost: tracker.lost, offCenter: offCenter(tracker.target) } : null,
    };
    const decision = isMat
      ? decideMat({ ...common, mat: currentMat() })
      : decideOrbit({ ...common, sensorsAvailable: s.available, pitchDeg: s.pitchDeg });
    aligned = decision.shoot || decision.message === 'guide.shooting';
    return decision;
  }

  const lookCanvas = document.createElement('canvas');
  lookCanvas.width = lookCanvas.height = APPEARANCE_SIDE;
  const lookContext = lookCanvas.getContext('2d', { willReadFrequently: true });

  /** The chosen object's picture in the current preview frame (hand pattern), or null. */
  function lookAtObject(): Float32Array | null {
    if (!tracker || !lookContext) return null;
    const { box } = tracker.target;
    const { width, height } = frameSize();
    // A square around the object's center, so its box changing shape does not stretch the picture.
    const side = Math.max(1, Math.max(box.w * width, box.h * height) * 1.1);
    lookContext.drawImage(
      video,
      (box.x + box.w / 2) * width - side / 2,
      (box.y + box.h / 2) * height - side / 2,
      side,
      side,
      0,
      0,
      APPEARANCE_SIDE,
      APPEARANCE_SIDE,
    );
    return appearance(lookContext.getImageData(0, 0, APPEARANCE_SIDE, APPEARANCE_SIDE).data);
  }

  function decideTurn(frame: FrameStats): GuidanceDecision {
    const s = sensors.state;
    const look = selectMode === 'tracking' ? lookAtObject() : null;
    const decision = decideHand({
      frame,
      sensorsAvailable: s.available,
      rotationRateDps: s.rotationRateDps,
      msSinceLastShot: performance.now() - lastShotAt,
      target:
        selectMode === 'tracking' && tracker ? { lost: tracker.lost, offCenter: offCenter(tracker.target) } : null,
      changeSinceShot: look && lookAtShot ? appearanceChange(look, lookAtShot) : null,
      changeSinceLook: look && previousLook ? appearanceChange(look, previousLook) : null,
    });
    previousLook = look;
    if (decision.shoot) lookAtShot = look;
    aligned = decision.shoot || decision.message === 'guide.shooting';
    return decision;
  }

  function decisionTick() {
    if (!running) return;
    const choosing = selectMode === 'loading' || selectMode === 'choosing';
    if (!paused && !busy && !choosing && video.readyState >= 2) {
      const frame = analyze(video);
      const decision = isPath
        ? decideWalk(frame)
        : hasRings
          ? decideRing(frame)
          : isHand
            ? decideTurn(frame)
            : decideSphere(frame);
      msg.textContent = t(decision.message);
      showArrow(decision.arrow);
      updateHud();
      if (decision.shoot) void shoot(true, frame);
    }
    setTimeout(decisionTick, DECISION_MS);
  }

  function drawLoop() {
    if (!running) return;
    const camera = isMat
      ? { headingDeg: currentMat()?.headingDeg ?? null, pitchDeg: currentMat()?.pitchDeg ?? null }
      : sensors.state;
    drawOverlay(overlay, spot, camera, aligned, ring, selectMode === 'off' ? null : outline, hints);
    requestAnimationFrame(drawLoop);
  }

  updateHud();
  decisionTick();
  drawLoop();
}

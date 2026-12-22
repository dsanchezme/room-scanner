import { addShot, deleteShots, listShots, saveRoom, uid, type Room } from '../db';
import { cameraCenter, turnRate, type ArPlace } from '../ar';
import { HitCollector } from '../surface';
import { ArSession, type ArNow } from '../ar-session';
import { analyzePixels, THUMB_H, THUMB_W } from '../quality';
import { kindOf, WALK_PROFILE } from '../kinds';
import { planOfTrace } from '../room-trace';
import { decideWalk, lookOf, plainStreak, WalkCoverage, type WalkBand, type WallNeed } from '../walk';
import { RoomCoverage, type CoverTarget } from '../wall-coverage';
import { t } from '../i18n';
import { $ } from '../html';
import { icons, spinner } from '../ui';
import { showCoach } from './coach';
import { confirmStartOver, showFailure, toJpeg } from './ar-capture';
import { traceRoom } from './plan-trace';
import { drawCoverageMap } from './walk-map';

/**
 * Capture screen for a room walked round with AR tracking (`walk` pattern). The user walks slowly
 * along the walls; a photo is taken whenever the phone has moved or turned enough since the last
 * one (`decideWalk` in `walk.ts`), and each keeps its camera pose and lens (`Shot.ar`). The screen
 * says what is missing (the ceiling, the floor) and warns at once when the walls are too plain to
 * work, while the user is still in the room. Device code, kept thin.
 *
 * As for objects, photos are placed in one AR session's space, so a capture is done in one go.
 *
 * The walk starts by tracing the room (`plan-trace.ts`), which can be skipped: its corners,
 * height, doors and windows share the photos' space, so the processing takes the walls from them
 * (`room-trace.ts`) and the space gets its floor plan too. With a trace, the walls are known
 * before the first photo: what the photos have seen is counted per wall, floor and ceiling
 * (`wall-coverage.ts`) and shown on a small plan, so the user sees which wall still needs photos.
 */

const DECISION_MS = 150;
/** Photos after which a walk may count as complete, with the room covered. */
const WALK_MIN_SHOTS = WALK_PROFILE.passes[0].minShots;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function openArWalk(root: HTMLElement, room: Room, onExit: () => void) {
  const existing = await listShots(room.id);
  await showCoach(root, room, () => undefined);
  if (existing.length && !(await confirmStartOver())) return onExit();

  root.innerHTML = `
    <div class="capture ar-capture">
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip"><span class="spot-label"></span></span>
        <span class="round-spacer"></span>
      </div>
      <canvas class="walk-map" role="img" aria-label="${t('walk.map')}" hidden></canvas>
      <div class="guide" role="status">${spinner()}<span class="msg">${t('arCapture.starting')}</span></div>
      <div class="cap-bottom">
        <div class="progress-row"><div class="progress"><div class="bar"></div></div></div>
        <div class="controls">
          <span class="round-spacer"></span>
          <button class="shutter" data-act="shoot" aria-label="${t('capture.shoot')}"></button>
          <button class="cap-button" data-act="finish">${t('capture.finish')}</button>
        </div>
      </div>
      <div class="flash"></div>
    </div>`;
  const captureEl = $(root, '.capture');
  const msg = $(root, '.msg');
  const working = $(root, '.guide .spinner');
  const label = $(root, '.spot-label');
  const bar = $(root, '.bar');
  const flash = $(root, '.flash');
  const finishButton = $(root, '[data-act=finish]');

  let ar: ArSession;
  try {
    ar = await ArSession.start(captureEl);
  } catch (error) {
    console.error('Could not start the AR session', error);
    showFailure(root, (await ArSession.supported()) ? t('arCapture.failed') : t('arCapture.unsupported'), onExit);
    return;
  }
  if (existing.length) await deleteShots(room.id);
  // A trace belongs to the walk it was taken in: a new walk drops the old one.
  delete room.walkTrace;
  working.classList.add('hidden');

  // First the room's outline, doors and windows, unless the user skips it.
  captureEl.classList.add('tracing');
  const traced = await traceRoom(captureEl, ar, {
    outdoor: kindOf(room) === 'outdoor',
    skippable: true,
    doneLabel: 'walk.startWalk',
    draftKey: room.id,
  });
  captureEl.classList.remove('tracing');
  const trace = traced.action === 'skip' ? null : traced.trace;
  if (trace) {
    room.walkTrace = trace;
    room.plan = planOfTrace(trace);
  }
  if (traced.action === 'exit') {
    ar.end();
    await saveRoom(room);
    return onExit();
  }
  // Saved before the first photo, so these photos never sit with an older walk's trace.
  await saveRoom(room);
  // Surfaces under a grid of rays come with every photo, for processing on the phone.
  ar.trackSurfaces();

  let running = true;
  let busy = false;
  let count = 0;
  let last: ArPlace | null = null;
  let lastShotAt = -Infinity;
  let previous: ArNow | null = null;
  const textures: number[] = [];
  const coverage = new WalkCoverage();
  // With a trace, what is seen is counted per wall, floor and ceiling instead.
  const roomCoverage = trace ? RoomCoverage.of(trace, kindOf(room) === 'outdoor') : null;
  const map = $<HTMLCanvasElement>(root, '.walk-map');
  map.hidden = !roomCoverage;
  const missing = (): WalkBand | WallNeed | null =>
    roomCoverage ? needOf(roomCoverage, roomCoverage.missing()) : coverage.missing();
  // Surfaces found between photos, kept with the next one.
  const between = new HitCollector();

  const update = () => {
    label.textContent = t('walk.count', { count });
    bar.style.width = `${Math.round((roomCoverage ?? coverage).progress() * 100)}%`;
    finishButton.classList.toggle('highlight', missing() === null && count >= WALK_MIN_SHOTS);
    if (roomCoverage && trace) drawCoverageMap(map, trace, roomCoverage, ar.now?.place ?? last);
  };

  const exit = async () => {
    if (!running) return;
    running = false;
    ar.end();
    await saveRoom(room);
    onExit();
  };
  $(root, '[data-act=exit]').addEventListener('click', () => void exit());
  finishButton.addEventListener('click', () => void exit());
  void ar.ended.then(() => void exit());
  $(root, '[data-act=shoot]').addEventListener('click', () => void shoot(false, null));

  async function shoot(auto: boolean, sharpness: number | null) {
    if (busy) return;
    busy = true;
    try {
      const frame = await ar.grab();
      const blob = await toJpeg(frame);
      const stats = analyzePixels(frame.pixels, frame.width, frame.height);
      const look = lookOf(frame.place);
      await addShot({
        id: uid(),
        roomId: room.id,
        blob,
        width: frame.width,
        height: frame.height,
        takenAt: Date.now(),
        headingDeg: look.headingDeg,
        pitchDeg: look.pitchDeg,
        spot: 0,
        sharpness: sharpness ?? stats.sharpness,
        stepsSinceLast: 0,
        auto,
        ar: frame.place,
        surface: [...frame.surface, ...between.take()],
        source: 'ar',
      });
      last = frame.place;
      lastShotAt = performance.now();
      textures.push(stats.texture);
      coverage.add(frame.place);
      roomCoverage?.add(frame.place);
      count++;
      update();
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

  async function decide() {
    const now = ar.now;
    const thumb = now ? await ar.grab({ width: THUMB_W, height: THUMB_H }) : null;
    const place = thumb?.place ?? null;
    if (thumb && place) between.add(thumb.surface, cameraCenter(place));
    const rate = place && previous ? turnRate(previous.place, place, (performance.now() - previous.time) / 1000) : 0;
    previous = place ? { place, time: performance.now() } : null;
    const decision = decideWalk({
      now: place,
      last,
      frame: thumb ? analyzePixels(thumb.pixels, thumb.width, thumb.height) : { sharpness: 0, texture: 0, clipped: 0 },
      rotationRateDps: rate,
      msSinceLastShot: performance.now() - lastShotAt,
      plainInARow: plainStreak(textures),
      missing: missing(),
    });
    if (roomCoverage && trace && running) drawCoverageMap(map, trace, roomCoverage, place);
    if (!running) return;
    msg.textContent = t(decision.message);
    if (decision.shoot) await shoot(true, null);
  }

  update();
  while (running) {
    if (!busy) {
      try {
        await decide();
      } catch (error) {
        console.warn('Could not check the camera picture', error);
      }
    }
    await sleep(DECISION_MS);
  }
}

/** What the small plan's coverage asks for, as the walk's guidance words it: a wall's top or bottom when only that is missing. */
function needOf(coverage: RoomCoverage, target: CoverTarget | null): WalkBand | WallNeed | null {
  if (target?.kind !== 'wall') return target?.kind ?? null;
  const gap = coverage.wallGap(target.wall);
  return gap === 'top' ? 'wallTop' : gap === 'bottom' ? 'wallBottom' : 'wall';
}

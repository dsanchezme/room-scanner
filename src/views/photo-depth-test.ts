import type { ArPlace } from '../ar';
import { ArSession } from '../ar-session';
import { DepthModel, MODEL_BYTES } from '../depth-model';
import {
  checkWalls,
  creaseHeight,
  EDGE_TOUCH,
  edgeTouch,
  fitTouchOffset,
  FloorLevel,
  FLOOR_LINE,
  floorLooksWrong,
  floorPoint,
  footPoints,
  footWall,
  lineDistance,
  onTapeWall,
  tapeGaps,
  tapeWall,
  touchWall,
  WALL_METHODS,
  wallFromFloor,
  wallTestStep,
  type EdgeTouch,
  type FloorLine,
  type FloorWall,
  type FootCrease,
  type TapeMark,
  type TapeWallFit,
  type WallMethod,
} from '../floor-line';
import { $, escapeHtml } from '../html';
import { getLocale, t } from '../i18n';
import { PHOTO_DEPTH, photoMark, type PhotoMarkSummary } from '../photo-depth';
import { href } from '../router';
import { rememberedSkirting, rememberSkirting, skirtingMeters } from './common';
import { frame, loadingLine, toast, topBar, withBusy } from '../ui';

/**
 * A test of walls found from photos, for phones whose ARCore gives no depth: the depth model
 * (`depth-model.ts`, on the phone) finds where the wall meets the floor and ARCore's floor puts it
 * in meters (`floor-line.ts`). The reference is in ARCore's floor too, so how the phone is held
 * does not count: the marks of a tape laid on the floor square to the wall, taken with the
 * reticle on ARCore's floor height, and the same wall measured again from other spots (how much
 * it moves needs no tape). What each tap did shows in the overlay, the only part seen in AR.
 * The photo's depth fitted to the hits (`photo-depth.ts`) is kept in the copied numbers only.
 * A tiled skirting the model takes for floor puts the crease on its top: with the skirting's
 * height (taped), each wall is also found with the creases cast that high, and the results say how
 * high up the wall the creases were. The same wall is also marked by hand: two points of its foot
 * with the reticle on ARCore's floor (no model), checked against the same tape, to compare both
 * ways. How high the phone was is shown too: held low, the floor is seen nearly edgewise and
 * small errors grow. And the wall is touched with the phone's edge, twice (`edgeTouch`): the camera
 * looks along the wall, so only where ARCore puts the phone counts, and the tape fits how far the
 * camera is from that edge. Nothing is sent; the last test is kept on this phone only
 * (`localStorage`), to see it again, until the user clears it. Thin.
 *
 * The user picks one way before starting, and the steps (`wallTestStep`) ask for one thing at a
 * time, saying what to aim at (the floor, the tape, the tape's wall or its foot) and which
 * measurement and point it is. A wall that is not the tape's (`onTapeWall`), tape marks that do
 * not agree (`tapeGaps`) and a floor the phone would be held too high above (`floorLooksWrong`)
 * are refused with what to do instead.
 */

/** The step is rewritten this often (ms). */
const SHOW_MS = 300;
/** Where the last test is kept on this phone. */
const LAST_KEY = 'roomScanner.lastWallTest';
/** The steps shown before the test starts. */
const PREP_STEPS = ['wallTest.prep.1', 'wallTest.prep.2', 'wallTest.prep.3'] as const;

/** One wall measurement: the wall found from its foot, and the photo's own depth for the record. */
interface WallMeasure {
  /** Where the camera was. */
  place: ArPlace;
  floorY: number;
  floor: FloorWall;
  /** The wall with the creases cast onto the skirting's top, when its height was given. */
  skirting: FloorWall | null;
  photo: PhotoMarkSummary;
}

/** A wall marked with the reticle: two points of its foot on ARCore's floor. */
interface FootTaken {
  points: [[number, number], [number, number]];
  floorY: number;
  line: FloorLine;
  /** How high above the floor the phone was at each point (meters). */
  phoneM: [number, number];
}

/** A wall touched twice with the phone's edge, and the camera-to-edge offset its line was drawn with. */
interface TouchTaken {
  touches: [EdgeTouch, EdgeTouch];
  offsetM: number;
  line: FloorLine;
}

/** A tape mark and the floor height it was taken on. */
interface TapeTaken extends TapeMark {
  floorY: number;
}

/** A measurement that found no wall, or was refused, and why: for the copied numbers. */
interface Miss {
  reason: 'noFloor' | 'noWall' | 'failed' | 'notTapeWall' | 'floorWrong' | 'tapeUneven';
  place?: ArPlace;
  /** For `noWall`: the creases found in the picture, and where they met the floor. */
  foot?: FootCrease[];
  /** For `notTapeWall`: the wall measured, and how it failed. */
  line?: FloorLine;
  fit?: TapeWallFit;
  /** For `floorWrong`: how high above the floor found the phone was (meters). */
  phoneM?: number;
  /** For `tapeUneven`: the tape marks dropped. */
  tape?: TapeTaken[];
}

/** A measured picture with where the wall's foot was seen, shown in the results (not copied: it is a photo). */
interface Shot {
  /** The measurement it belongs to (from 0), or null when it found no wall. */
  wall: number | null;
  url: string;
}

interface Outcome {
  /** The way chosen (missing on tests kept before one was chosen). */
  method?: WallMethod;
  /** The skirting's height (meters, taped), or null when not given. */
  skirtingM: number | null;
  tape: TapeTaken[];
  walls: WallMeasure[];
  feet: FootTaken[];
  touches: TouchTaken[];
  misses: Miss[];
  shots: Shot[];
}

export async function showPhotoDepthTest(app: HTMLElement) {
  app.innerHTML = frame(
    'settings',
    `${topBar({ back: { href: href({ name: 'settings' }), label: t('settings.title') } })}
    <header class="page-head"><h1>${t('wallTest.title')}</h1></header>
    <main class="content">
      <p class="muted">${t('wallTest.intro')}</p>
      <div class="card" data-role="support">${loadingLine(t('arTest.checking'), 'muted')}</div>
      <div data-role="result"></div>
      <div data-role="saved"></div>
      <div id="photo-overlay" class="ar-overlay" hidden>
        <div class="ar-reticle" aria-hidden="true"></div>
        <p class="ar-target" data-role="target" hidden></p>
        <p class="ar-step" data-role="step" aria-live="polite"></p>
        <div class="depth-live">
          <canvas class="photo-shot" width="${PHOTO_DEPTH.inputWidth}" height="${PHOTO_DEPTH.inputHeight}" aria-hidden="true" hidden></canvas>
          <p class="small" data-role="last"></p>
        </div>
        <div class="actions-row">
          <button class="primary" data-act="tape" hidden></button>
          <button class="primary" data-act="foot" hidden></button>
          <button class="primary" data-act="touch" hidden></button>
          <button class="primary" data-act="wall" hidden>${t('wallTest.wall')}</button>
          <button class="secondary" data-act="stop">${t('arTest.stop')}</button>
        </div>
      </div>
    </main>`,
  );
  // The last test shows even where AR does not, to look at it again.
  showSaved(app);
  const support = $(app, '[data-role=support]');
  if (!(await ArSession.supported())) {
    support.innerHTML = `<p>${t('arTest.unsupported')}</p>`;
    return;
  }
  const methods = WALL_METHODS.map(
    (method, i) => `<label class="kind-option">
        <input type="radio" name="wall-method" value="${method}" ${i === 0 ? 'checked' : ''}>
        <span><strong>${t(`wallTest.method.${method}`)}</strong><span class="muted small">${t(`wallTest.method.${method}.hint`)}</span></span>
      </label>`,
  ).join('');
  support.innerHTML = `<p>${t('wallTest.prep')}</p>
    <ol class="ar-prep">${PREP_STEPS.map((key) => `<li>${t(key)}</li>`).join('')}</ol>
    <fieldset class="kinds wall-methods"><legend>${t('wallTest.method')}</legend>${methods}</fieldset>
    <label class="field">${t('wallTest.skirting')}
      <input type="number" inputmode="decimal" min="0" max="40" step="0.5" data-role="skirting" value="${escapeHtml(rememberedSkirting())}"></label>
    <button class="primary" data-act="start">${t('arTest.start')}</button>`;
  let model: DepthModel | null = null;
  addEventListener('hashchange', () => model?.release(), { once: true });

  $(app, '[data-act=start]').addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const method = ($<HTMLInputElement>(app, '[name=wall-method]:checked').value as WallMethod) ?? 'touch';
    const busyLine =
      method === 'photo' && !model
        ? t('wallTest.downloading', { done: mb(0), total: mb(MODEL_BYTES) })
        : t('arTest.starting');
    void withBusy(button, busyLine, async () => {
      // Only photos need the depth model: downloaded once, the busy line saying how far it got.
      if (method === 'photo' && !model) {
        const label = button.querySelector('span:not(.spinner)');
        try {
          model = await DepthModel.load((bytes, total) => {
            if (label) {
              label.textContent =
                bytes < total
                  ? t('wallTest.downloading', { done: mb(bytes), total: mb(total) })
                  : t('wallTest.preparing');
            }
          });
        } catch (error) {
          console.error('The depth model could not be loaded', error);
          toast(t('wallTest.loadFailed'), true);
          return;
        }
        if (label) label.textContent = t('arTest.starting');
      }
      try {
        const typed = $<HTMLInputElement>(app, '[data-role=skirting]').value;
        rememberSkirting(typed);
        const skirtingM = skirtingMeters(typed);
        const outcome = await runTest(app, method, model, skirtingM);
        showResult($(app, '[data-role=result]'), outcome, null);
        keep(app, outcome);
      } catch (error) {
        console.error('Wall test failed', error);
        $(app, '#photo-overlay').hidden = true;
        toast(t('arTest.failed'), true);
      }
    });
  });
}

/** Megabytes with one decimal, for the download line. */
const mb = (bytes: number) => (bytes / 1e6).toFixed(1);
/** Centimeters with one decimal. */
const cm = (m: number) => (m * 100).toFixed(1);
/** Centimeters with one decimal and a sign (none on zero: no "-0.0"). */
const signedCm = (m: number) => {
  const tenths = Math.round(m * 1000) / 10;
  return `${tenths > 0 ? '+' : ''}${(tenths || 0).toFixed(1)}`;
};
/** The least gap between two points of a foot, in whole centimeters. */
const footGapCm = String(Math.round(FLOOR_LINE.footGapM * 100));

/** Runs one session until the user finishes it. */
async function runTest(
  app: HTMLElement,
  method: WallMethod,
  model: DepthModel | null,
  skirtingM: number | null,
): Promise<Outcome> {
  const overlay = $(app, '#photo-overlay');
  const targetLine = $(app, '[data-role=target]');
  const stepLine = $(app, '[data-role=step]');
  const last = $(app, '[data-role=last]');
  const canvas = $<HTMLCanvasElement>(app, '.photo-shot');
  const tapeButton = $<HTMLButtonElement>(app, '[data-act=tape]');
  const wallButton = $<HTMLButtonElement>(app, '[data-act=wall]');
  const footButton = $<HTMLButtonElement>(app, '[data-act=foot]');
  const touchButton = $<HTMLButtonElement>(app, '[data-act=touch]');
  overlay.hidden = false;
  const ar = await ArSession.start(overlay);
  ar.trackSurfaces();
  const outcome: Outcome = { method, skirtingM, tape: [], walls: [], feet: [], touches: [], misses: [], shots: [] };
  /** Measurements the chosen way so far. */
  const measured = () =>
    method === 'touch' ? outcome.touches.length : method === 'foot' ? outcome.feet.length : outcome.walls.length;
  let busy = false;
  /** The first point of a wall's foot, while the second is awaited. */
  let firstFoot: { point: [number, number]; phoneM: number } | null = null;
  /** The first touch of a wall with the phone's edge, while the second is awaited. */
  let firstTouch: EdgeTouch | null = null;
  let shown = 0;
  // The floor seen during the whole session, not only in the measured frame: its height is ARCore's best.
  const level = new FloorLevel();

  /** ARCore's floor height now: from the floor seen so far, below where the camera is. */
  const floorNow = () => {
    const place = ar.now?.place;
    return place ? level.height() : null;
  };
  const show = () => {
    const step = wallTestStep({
      located: ar.now !== null,
      floorFound: floorNow() !== null,
      method,
      tapeMarks: outcome.tape.length,
      measured: measured(),
      pending: firstFoot !== null || firstTouch !== null,
      busy,
    });
    targetLine.hidden = step.target === null;
    targetLine.textContent = step.target ? t(`wallTest.target.${step.target}`) : '';
    stepLine.textContent = t(step.key, step.values);
    tapeButton.hidden = step.action !== 'tape';
    tapeButton.textContent = t('wallTest.tape', { meters: outcome.tape.length + 1 });
    wallButton.hidden = step.action !== 'photo';
    footButton.hidden = step.action !== 'foot';
    footButton.textContent = t(firstFoot ? 'wallTest.footSecond' : 'wallTest.foot');
    touchButton.hidden = step.action !== 'touch';
    touchButton.textContent = t(firstTouch ? 'wallTest.touchSecond' : 'wallTest.touch');
  };
  show();
  ar.onFrame = () => {
    const place = ar.now?.place;
    if (place) level.add(ar.surfaceHits, place.view[13]);
    const now = performance.now();
    if (now - shown < SHOW_MS) return;
    shown = now;
    show();
  };

  /** What the last tap did: kept under the step (a toast goes away), and as a toast. */
  const tell = (text: string, isError = false) => {
    last.textContent = text;
    last.classList.toggle('error-text', isError);
    toast(text, isError);
  };

  /**
   * Whether the floor found cannot be right where the phone is: then it is forgotten, to be found
   * again (the step goes back to the floor), and the user is told.
   */
  const floorWrong = (place: ArPlace, floorY: number) => {
    const phoneM = place.view[13] - floorY;
    if (!floorLooksWrong(phoneM)) return false;
    level.reset();
    firstFoot = null;
    outcome.misses.push({ reason: 'floorWrong', place, phoneM });
    tell(t('wallTest.floorWrong', { m: phoneM.toFixed(2) }), true);
    return true;
  };

  /**
   * Whether a wall measured is the tape's; if not it is kept only in the copied numbers, the
   * measurement starts again, and the user is told why.
   */
  const notTapeWall = (line: FloorLine, place?: ArPlace) => {
    const fit = onTapeWall(line, outcome.tape);
    if (!fit || fit.ok) return false;
    outcome.misses.push({ reason: 'notTapeWall', place, line, fit });
    tell(
      fit.reason === 'turned'
        ? t('wallTest.notTapeWall.turned', { deg: fit.deg.toFixed(0) })
        : t('wallTest.notTapeWall.far', { cm: cm(fit.offM) }),
      true,
    );
    return true;
  };

  /** Runs one step with the buttons put away, then shows the next one. */
  const step = (work: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    show();
    void work()
      .catch((error: unknown) => {
        console.error('A wall test step failed', error);
        tell(t('wallTest.measureFailed'), true);
      })
      .finally(() => {
        busy = false;
        show();
      });
  };

  // The mark is where the reticle's ray meets ARCore's floor: the same floor the wall is found on.
  tapeButton.addEventListener('click', () =>
    step(async () => {
      const place = ar.now?.place;
      const floorY = floorNow();
      if (!place || floorY === null) return tell(t('wallTest.noFloor'), true);
      if (floorWrong(place, floorY)) return;
      const point = floorPoint(place, floorY);
      if (!point) return tell(t('wallTest.tapeNoFloor'), true);
      const meters = outcome.tape.length + 1;
      outcome.tape.push({ meters, point, floorY });
      // With every mark taken, the meters between them must agree: else they are taken again.
      const gaps = tapeGaps(outcome.tape);
      if (gaps && !gaps.even) {
        outcome.misses.push({ reason: 'tapeUneven', tape: outcome.tape });
        outcome.tape = [];
        return tell(t('wallTest.tapeUneven', { a: cm(gaps.gapsM[0]), b: cm(gaps.gapsM[1]) }), true);
      }
      tell(t('wallTest.tapeMarked', { meters }));
    }),
  );

  // Two points of the wall's foot, aimed at by the user where the floor meets the wall.
  footButton.addEventListener('click', () =>
    step(async () => {
      const place = ar.now?.place;
      const floorY = floorNow();
      if (!place || floorY === null) return tell(t('wallTest.noFloor'), true);
      if (floorWrong(place, floorY)) return;
      const point = floorPoint(place, floorY);
      if (!point) return tell(t('wallTest.footNoFloor'), true);
      const phoneM = place.view[13] - floorY;
      if (!firstFoot) {
        firstFoot = { point, phoneM };
        return tell(t('wallTest.footFirst'));
      }
      const line = footWall(firstFoot.point, point);
      if (!line) {
        const gap = Math.hypot(point[0] - firstFoot.point[0], point[1] - firstFoot.point[1]);
        return tell(t('wallTest.footTooClose', { cm: cm(gap), min: footGapCm }), true);
      }
      if (notTapeWall(line, place)) {
        firstFoot = null;
        return;
      }
      outcome.feet.push({ points: [firstFoot.point, point], floorY, line, phoneM: [firstFoot.phoneM, phoneM] });
      firstFoot = null;
      const n = outcome.feet.length;
      const mark = outcome.tape[0];
      tell(
        mark
          ? t('wallTest.footTape', { n, meters: mark.meters, cm: cm(lineDistance(line, mark.point)) })
          : t('wallTest.footSaved', { n }),
      );
    }),
  );

  // Two touches of the wall with the phone's right edge (the camera's side), the camera looking along it.
  touchButton.addEventListener('click', () =>
    step(async () => {
      const place = ar.now?.place;
      if (!place) return tell(t('wallTest.touchLost'), true);
      const touch = edgeTouch(place);
      if (!touch) return tell(t('wallTest.touchUpright'), true);
      if (!firstTouch) {
        firstTouch = touch;
        return tell(t('wallTest.touchFirst'));
      }
      const offsetM = EDGE_TOUCH.offsetM;
      const line = touchWall(firstTouch, touch, offsetM);
      if (!line) {
        const gap = Math.hypot(touch.camera[0] - firstTouch.camera[0], touch.camera[1] - firstTouch.camera[1]);
        return tell(t('wallTest.touchTooClose', { cm: cm(gap), min: footGapCm }), true);
      }
      if (notTapeWall(line, place)) {
        firstTouch = null;
        return;
      }
      outcome.touches.push({ touches: [firstTouch, touch], offsetM, line });
      firstTouch = null;
      const n = outcome.touches.length;
      const mark = outcome.tape[0];
      tell(
        mark
          ? t('wallTest.touchTape', { n, meters: mark.meters, cm: cm(lineDistance(line, mark.point)) })
          : t('wallTest.touchSaved', { n }),
      );
    }),
  );

  wallButton.addEventListener('click', () =>
    step(async () => {
      if (!model) return;
      let shot;
      let run;
      try {
        shot = await ar.grab({ width: PHOTO_DEPTH.inputWidth, height: PHOTO_DEPTH.inputHeight });
        run = await model.run(shot.pixels, shot.width, shot.height);
      } catch (error) {
        outcome.misses.push({ reason: 'failed' });
        throw error;
      }
      const { map, seconds } = run;
      const place = shot.place;
      const floorY = level.height();
      if (floorY === null) {
        outcome.misses.push({ reason: 'noFloor', place });
        return tell(t('wallTest.noFloor'), true);
      }
      if (floorWrong(place, floorY)) return;
      const floor = wallFromFloor(map, place, floorY);
      // The picture with where the wall's foot was seen, now and in the results.
      const foot = floor?.foot ?? footPoints(map, place, floorY);
      drawShot(canvas, shot.pixels, foot);
      canvas.hidden = false;
      outcome.shots.push({ wall: floor ? outcome.walls.length : null, url: canvas.toDataURL('image/jpeg', 0.8) });
      if (!floor) {
        outcome.misses.push({ reason: 'noWall', place, foot });
        return tell(t('wallTest.noWall'), true);
      }
      if (notTapeWall(floor.line, place)) {
        outcome.shots[outcome.shots.length - 1].wall = null;
        return;
      }
      const photo = photoMark(
        map,
        shot.place,
        shot.surface.map((h) => h.p),
        null,
        seconds,
      );
      const skirting = skirtingM === null ? null : wallFromFloor(map, place, floorY + skirtingM);
      outcome.walls.push({ place, floorY, floor, skirting, photo });
      const values = {
        n: outcome.walls.length,
        straight: cm(floor.straightM),
        used: floor.used,
        columns: FLOOR_LINE.columns,
        seconds: seconds.toFixed(1),
      };
      // With the tape marked, the first mark's distance to this wall tells at once how it went.
      const mark = outcome.tape[0];
      if (!mark) return tell(t('wallTest.last', values));
      const withSkirting = skirting
        ? t('wallTest.lastSkirting', { cm: cm(lineDistance(skirting.line, mark.point)) })
        : '';
      tell(
        t('wallTest.lastTape', { ...values, meters: mark.meters, cm: cm(lineDistance(floor.line, mark.point)) }) +
          withSkirting,
      );
    }),
  );

  $(app, '[data-act=stop]').addEventListener('click', () => ar.end(), { once: true });
  await ar.ended;
  overlay.hidden = true;
  return outcome;
}

/** Dot colors: a crease the wall's line kept, one it left out, one whose ray missed the floor. */
const KEPT = '#3ddc84';
const LEFT_OUT = '#ffb020';
const NO_FLOOR = '#ff4d4d';

/**
 * The measured picture with a dot where each column's crease was seen, and a dashed line where
 * the search starts (nothing above it is looked at): what the wall's foot was taken to be.
 */
function drawShot(canvas: HTMLCanvasElement, pixels: Uint8ClampedArray, foot: readonly FootCrease[]) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  ctx.setLineDash([8, 6]);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, FLOOR_LINE.fromY * height);
  ctx.lineTo(width, FLOOR_LINE.fromY * height);
  ctx.stroke();
  ctx.setLineDash([]);
  for (const crease of foot) {
    ctx.fillStyle = crease.kept ? KEPT : crease.point ? LEFT_OUT : NO_FLOOR;
    ctx.strokeStyle = '#000';
    ctx.beginPath();
    ctx.arc(crease.x * width, crease.y * height, 7, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
}

/** A test kept on this phone (those kept before the reticle or the edge were added have no `feet` or `touches`). */
interface Kept {
  savedAt: string;
  outcome: Omit<Outcome, 'feet' | 'touches'> & { feet?: FootTaken[]; touches?: TouchTaken[] };
}

/** Keeps the test on this phone, to see it again (the photos too: they never leave it). */
function keep(app: HTMLElement, outcome: Outcome) {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ savedAt: new Date().toISOString(), outcome } satisfies Kept));
  } catch (error) {
    console.warn('The wall test could not be kept on this phone', error);
    toast(t('wallTest.notSaved'), true);
    return;
  }
  $(app, '[data-role=saved]').innerHTML = '';
}

/** The test kept on this phone, or null (none, or unreadable). */
function readKept(): Kept | null {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as Kept | null;
  } catch {
    return null;
  }
}

/** The last test kept on this phone, under the start, with a button to clear it. */
function showSaved(app: HTMLElement) {
  const host = $(app, '[data-role=saved]');
  const saved = readKept();
  if (!saved?.outcome) return;
  showResult(
    host,
    { ...saved.outcome, feet: saved.outcome.feet ?? [], touches: saved.outcome.touches ?? [] },
    new Date(saved.savedAt),
  );
  host
    .querySelector('.card')
    ?.insertAdjacentHTML('beforeend', `<button class="ghost" data-act="forget">${t('wallTest.forget')}</button>`);
  $(host, '[data-act=forget]').addEventListener('click', () => {
    localStorage.removeItem(LAST_KEY);
    host.innerHTML = '';
  });
}

/** How much the wall moved between measurements, or null with fewer than two. */
const spreadLine = (check: ReturnType<typeof checkWalls>, n: number) =>
  check.spreadM !== null && check.angleSpreadDeg !== null
    ? t('wallTest.spread', { n, cm: cm(check.spreadM), deg: check.angleSpreadDeg.toFixed(1) })
    : null;

/** Small paragraphs of the lines given, leaving out the missing ones. */
const paragraphs = (lines: readonly (string | null)[]) =>
  lines
    .filter((line): line is string => line !== null)
    .map((line) => `<p class="small">${line}</p>`)
    .join('');

/** Errors of each tape mark against a wall's line (meters), found minus taped. */
const markErrors = (line: { at: [number, number]; normal: [number, number] }, tape: readonly TapeMark[]) =>
  tape.map((mark) => lineDistance(line, mark.point) - mark.meters);

const errorList = (errors: readonly number[], tape: readonly TapeMark[]) =>
  tape.map((mark, j) => t('wallTest.markError', { meters: mark.meters, cm: signedCm(errors[j]) })).join(' · ');

/** The results of a test, just run (`savedAt` null) or kept from an earlier one. */
function showResult(host: HTMLElement, outcome: Outcome, savedAt: Date | null) {
  const { skirtingM, tape, walls, feet, touches, misses, shots } = outcome;
  const touchCheck = checkWalls(
    touches.map((w) => w.line),
    tape,
  );
  // The camera-to-edge offset the tape gives, and how the walls come out with it.
  const touchFit = fitTouchOffset(
    touches.map((w) => w.touches),
    tape,
  );
  const footCheck = checkWalls(
    feet.map((f) => f.line),
    tape,
  );
  const check = checkWalls(
    walls.map((w) => w.floor.line),
    tape,
  );
  // With the skirting: the walls where its height found one.
  const skirted = walls.flatMap((w) => (w.skirting ? [w.skirting] : []));
  const skirtingCheck =
    skirtingM !== null && skirted.length
      ? checkWalls(
          skirted.map((w) => w.line),
          tape,
        )
      : null;
  // How high up the wall (the one the tape gives) the creases the line kept were.
  const taped = tapeWall(tape);
  const dotsM = walls.map((w) => (taped ? creaseHeight(w.floor.foot, w.place, taped, w.floorY) : null));
  const seconds = walls.length ? walls.reduce((s, w) => s + w.photo.modelSeconds, 0) / walls.length : null;
  const report = JSON.stringify(
    {
      test: 'wallFromFloor',
      model: 'depth-anything-v2-small-uint8',
      input: { width: PHOTO_DEPTH.inputWidth, height: PHOTO_DEPTH.inputHeight },
      skirtingM,
      tape,
      walls,
      misses,
      check,
      skirtingCheck,
      dotsM,
      feet,
      footCheck,
      touches,
      touchCheck,
      touchFit,
      userAgent: navigator.userAgent,
    },
    null,
    1,
  );
  const rows = walls
    .map((wall, i) => {
      const errors = tape.length ? errorList(check.errors[i], tape) : t('wallTest.noTape');
      const straight = t('wallTest.straight', { cm: cm(wall.floor.straightM) });
      const dots = dotsM[i] !== null ? ` · ${t('wallTest.dots', { cm: cm(dotsM[i]!) })}` : '';
      const phone = ` · ${t('wallTest.phone', { cm: cm(wall.place.view[13] - wall.floorY) })}`;
      const skirting =
        skirtingM !== null && wall.skirting && tape.length
          ? `<br><span class="muted small">${t('wallTest.result.skirting', {
              cm: cm(skirtingM),
              errors: errorList(markErrors(wall.skirting.line, tape), tape),
            })}</span>`
          : '';
      const shot = shots.find((s) => s.wall === i);
      return `<li class="wall-shot">${shot ? `<img src="${shot.url}" alt="">` : ''}
        <p><strong>${t('wallTest.result.measure', { n: i + 1 })}</strong>
        <span class="muted small">${errors} · ${straight}${dots}${phone}</span>${skirting}</p></li>`;
    })
    .join('');
  const missed = shots
    .filter((s) => s.wall === null)
    .map(
      (s) => `<li class="wall-shot"><img src="${s.url}" alt="">
        <p><strong>${t('wallTest.result.miss')}</strong></p></li>`,
    )
    .join('');
  const lines = paragraphs([
    spreadLine(check, walls.length),
    seconds !== null ? t('wallTest.seconds', { seconds: seconds.toFixed(1) }) : null,
    misses.length ? t('wallTest.misses', { n: misses.length }) : null,
  ]);
  const footRows = feet
    .map((foot, i) => {
      const errors = tape.length ? errorList(footCheck.errors[i], tape) : t('wallTest.noTape');
      const [a, b] = foot.points;
      const gap = t('wallTest.footGap', { cm: cm(Math.hypot(b[0] - a[0], b[1] - a[1])) });
      const phone = t('wallTest.phone', { cm: cm((foot.phoneM[0] + foot.phoneM[1]) / 2) });
      return `<li><p><strong>${t('wallTest.result.foot', { n: i + 1 })}</strong>
        <span class="muted small">${errors} · ${gap} · ${phone}</span></p></li>`;
    })
    .join('');
  const footSection = feet.length
    ? `<h3 class="wall-way">${t('wallTest.result.feet')}</h3>
      <ol class="depth-marks">${footRows}</ol>${paragraphs([spreadLine(footCheck, feet.length)])}
      <p><strong>${t(`wallTest.verdict.${footCheck.verdict}`)}</strong></p>`
    : '';
  const touchRows = touches
    .map((wall, i) => {
      const errors = tape.length ? errorList(touchCheck.errors[i], tape) : t('wallTest.noTape');
      const [a, b] = wall.touches;
      const gap = t('wallTest.touchGap', { cm: cm(Math.hypot(b.camera[0] - a.camera[0], b.camera[1] - a.camera[1])) });
      return `<li><p><strong>${t('wallTest.result.foot', { n: i + 1 })}</strong>
        <span class="muted small">${errors} · ${gap}</span></p></li>`;
    })
    .join('');
  const offsetUsed = touches.length ? touches[0].offsetM : EDGE_TOUCH.offsetM;
  const touchSection = touches.length
    ? `<h3 class="wall-way">${t('wallTest.result.touches')}</h3>
      <p class="muted small">${t('wallTest.touchOffset', { cm: cm(offsetUsed) })}</p>
      <ol class="depth-marks">${touchRows}</ol>${paragraphs([
        spreadLine(touchCheck, touches.length),
        touchFit ? t('wallTest.touchFit', { cm: cm(touchFit.offsetM), worst: cm(touchFit.worstM) }) : null,
      ])}
      <p><strong>${t(`wallTest.verdict.${touchCheck.verdict}`)}</strong></p>`
    : '';
  const title = savedAt ? t('wallTest.saved', { date: savedAt.toLocaleString(getLocale()) }) : t('arTest.result.title');
  const skirtingVerdict = skirtingCheck
    ? `<p>${t('wallTest.verdict.skirting', { cm: cm(skirtingM!), verdict: t(`wallTest.verdict.${skirtingCheck.verdict}`) })}</p>`
    : '';
  const photoSection =
    walls.length || shots.length
      ? `<h3 class="wall-way">${t('wallTest.result.photos')}</h3>
        ${walls.length ? `<ol class="depth-marks">${rows}</ol>${lines}` : ''}
        ${missed ? `<ol class="depth-marks">${missed}</ol>` : ''}
        ${shots.length ? `<p class="muted small">${t('wallTest.shotsKey')}</p>` : ''}
        <p><strong>${t(`wallTest.verdict.${check.verdict}`)}</strong></p>
        ${skirtingVerdict}`
      : '';
  host.innerHTML = `
    <section class="group">
      <h2 class="section-label">${title}</h2>
      <div class="card">
        ${
          footSection || touchSection || photoSection
            ? footSection + touchSection + photoSection
            : `<p>${t('wallTest.noWalls')}</p>`
        }
        <button class="secondary" data-act="copy">${t('arTest.copy')}</button>
      </div>
    </section>`;
  $(host, '[data-act=copy]').addEventListener('click', () => {
    void navigator.clipboard.writeText(report).then(
      () => toast(t('arTest.copied')),
      () => toast(t('arTest.copyFailed'), true),
    );
  });
}

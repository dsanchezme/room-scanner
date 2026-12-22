import { worldRay } from '../ar';
import { ArSession } from '../ar-session';
import { DepthModel, MODEL_BYTES } from '../depth-model';
import {
  checkWalls,
  floorHeight,
  FLOOR_LINE,
  lineDistance,
  wallFromFloor,
  wallTestStep,
  type FloorWall,
  type TapeMark,
} from '../floor-line';
import { $ } from '../html';
import { t } from '../i18n';
import { PHOTO_DEPTH, photoMark, sampleMap, type PhotoMarkSummary, type ValueMap } from '../photo-depth';
import { href } from '../router';
import type { SurfaceHit } from '../surface';
import { frame, loadingLine, toast, topBar, withBusy } from '../ui';

/**
 * A test of walls found from photos, for phones whose ARCore gives no depth: the depth model
 * (`depth-model.ts`, on the phone) finds where the wall meets the floor and ARCore's floor puts it
 * in meters (`floor-line.ts`). The reference is in ARCore's floor too, so how the phone is held
 * does not count: the marks of a tape laid on the floor square to the wall, taken with the
 * reticle, and the same wall measured again from other spots (how much it moves needs no tape).
 * The photo's depth fitted to the hits (`photo-depth.ts`) is kept in the copied numbers only.
 * Nothing is recorded or sent; the numbers stay on the screen until copied. Thin.
 */

/** The step is rewritten this often (ms). */
const SHOW_MS = 300;
/** Floor hits kept from the session's frames for ARCore's floor height, the latest ones. */
const FLOOR_HITS_KEPT = 2000;
/** A tape mark must be this close to the floor's height (meters), or the reticle was not on the floor. */
const ON_FLOOR_M = 0.05;
/** The steps shown before the test starts. */
const PREP_STEPS = ['wallTest.prep.1', 'wallTest.prep.2', 'wallTest.prep.3', 'wallTest.prep.4'] as const;

/** One wall measurement: the wall found from its foot, and the photo's own depth for the record. */
interface WallMeasure {
  floorY: number;
  floor: FloorWall;
  photo: PhotoMarkSummary;
}

interface Outcome {
  tape: TapeMark[];
  walls: WallMeasure[];
  /** Measurements where no wall was found (no floor, or no crease). */
  misses: number;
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
      <div id="photo-overlay" class="ar-overlay" hidden>
        <div class="ar-reticle" aria-hidden="true"></div>
        <p class="ar-step" data-role="step" aria-live="polite"></p>
        <div class="depth-live">
          <canvas class="photo-map" width="45" height="100" aria-hidden="true" hidden></canvas>
          <p class="small" data-role="last"></p>
        </div>
        <div class="actions-row">
          <button class="primary" data-act="tape" hidden></button>
          <button class="primary" data-act="wall" hidden>${t('wallTest.wall')}</button>
          <button class="secondary" data-act="stop">${t('arTest.stop')}</button>
        </div>
      </div>
    </main>`,
  );
  const support = $(app, '[data-role=support]');
  if (!(await ArSession.supported())) {
    support.innerHTML = `<p>${t('arTest.unsupported')}</p>`;
    return;
  }
  support.innerHTML = `<p>${t('wallTest.prep')}</p>
    <ol class="ar-prep">${PREP_STEPS.map((key) => `<li>${t(key)}</li>`).join('')}</ol>
    <button class="primary" data-act="load">${t('wallTest.load')}</button>`;
  let model: DepthModel | null = null;
  addEventListener('hashchange', () => model?.release(), { once: true });

  $(app, '[data-act=load]').addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    void withBusy(button, t('wallTest.downloading', { done: mb(0), total: mb(MODEL_BYTES) }), async () => {
      // The busy button holds the spinner and then the line saying what happens.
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
      button.hidden = true;
      button.insertAdjacentHTML('afterend', `<button class="primary" data-act="start">${t('arTest.start')}</button>`);
      $(app, '[data-act=start]').addEventListener('click', (start) => {
        const startButton = start.currentTarget as HTMLButtonElement;
        void withBusy(startButton, t('arTest.starting'), async () => {
          try {
            showResult(app, await runTest(app, model!));
          } catch (error) {
            console.error('Wall test failed', error);
            $(app, '#photo-overlay').hidden = true;
            toast(t('arTest.failed'), true);
          }
        });
      });
    });
  });
}

/** Megabytes with one decimal, for the download line. */
const mb = (bytes: number) => (bytes / 1e6).toFixed(1);
/** Centimeters with one decimal. */
const cm = (m: number) => (m * 100).toFixed(1);
/** Centimeters with one decimal and a sign. */
const signedCm = (m: number) => `${m > 0 ? '+' : ''}${cm(m)}`;

/** Runs one session until the user finishes it. */
async function runTest(app: HTMLElement, model: DepthModel): Promise<Outcome> {
  const overlay = $(app, '#photo-overlay');
  const stepLine = $(app, '[data-role=step]');
  const last = $(app, '[data-role=last]');
  const canvas = $<HTMLCanvasElement>(app, '.photo-map');
  const tapeButton = $<HTMLButtonElement>(app, '[data-act=tape]');
  const wallButton = $<HTMLButtonElement>(app, '[data-act=wall]');
  overlay.hidden = false;
  const ar = await ArSession.start(overlay);
  ar.trackSurfaces();
  const outcome: Outcome = { tape: [], walls: [], misses: 0 };
  let busy = false;
  let shown = 0;
  // The floor seen while walking, not only in the measured frame: its height is ARCore's best.
  const floorHits: SurfaceHit[] = [];

  const show = () => {
    const step = wallTestStep(ar.now !== null, outcome.tape.length, outcome.walls.length, busy);
    stepLine.textContent = t(step.key, step.values);
    tapeButton.hidden = !step.canTape;
    tapeButton.textContent = t('wallTest.tape', { meters: outcome.tape.length + 1 });
    wallButton.hidden = !step.canWall;
  };
  show();
  ar.onFrame = () => {
    for (const hit of ar.surfaceHits) if (hit.n[1] >= FLOOR_LINE.floorNormal) floorHits.push(hit);
    if (floorHits.length > FLOOR_HITS_KEPT) floorHits.splice(0, floorHits.length - FLOOR_HITS_KEPT);
    const now = performance.now();
    if (now - shown < SHOW_MS) return;
    shown = now;
    show();
  };

  /** Runs one step with the buttons put away, then shows the next one. */
  const step = (work: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    show();
    void work()
      .catch((error: unknown) => {
        console.error('A wall test step failed', error);
        toast(t('wallTest.measureFailed'), true);
      })
      .finally(() => {
        busy = false;
        show();
      });
  };

  tapeButton.addEventListener('click', () =>
    step(async () => {
      const place = ar.now?.place;
      if (!place) return;
      const hit = await ar.hitTest(worldRay(place, 0.5, 0.5));
      if (!hit) return toast(t('wallTest.tapeMissed'), true);
      const floorY = floorHeight(floorHits, place.view[13]);
      if (floorY !== null && Math.abs(hit[1] - floorY) > ON_FLOOR_M) return toast(t('wallTest.tapeNotFloor'), true);
      const meters = outcome.tape.length + 1;
      outcome.tape.push({ meters, point: [hit[0], hit[2]] });
      toast(t('wallTest.tapeMarked', { meters }));
    }),
  );

  wallButton.addEventListener('click', () =>
    step(async () => {
      const shot = await ar.grab({ width: PHOTO_DEPTH.inputWidth, height: PHOTO_DEPTH.inputHeight });
      const floorY = floorHeight([...floorHits, ...shot.surface], shot.place.view[13]);
      if (floorY === null) {
        outcome.misses++;
        return toast(t('wallTest.noFloor'), true);
      }
      const { map, seconds } = await model.run(shot.pixels, shot.width, shot.height);
      drawMap(canvas, map);
      canvas.hidden = false;
      const floor = wallFromFloor(map, shot.place, floorY);
      if (!floor) {
        outcome.misses++;
        return toast(t('wallTest.noWall'), true);
      }
      const photo = photoMark(
        map,
        shot.place,
        shot.surface.map((h) => h.p),
        null,
        seconds,
      );
      outcome.walls.push({ floorY, floor, photo });
      const n = outcome.walls.length;
      const values = {
        n,
        straight: cm(floor.straightM),
        used: floor.used,
        columns: FLOOR_LINE.columns,
        seconds: seconds.toFixed(1),
      };
      // With the tape marked, the first mark's distance to this wall tells at once how it went.
      const mark = outcome.tape[0];
      last.textContent = mark
        ? t('wallTest.lastTape', { ...values, meters: mark.meters, cm: cm(lineDistance(floor.line, mark.point)) })
        : t('wallTest.last', values);
      toast(t('wallTest.measured', { n }));
    }),
  );

  $(app, '[data-act=stop]').addEventListener('click', () => ar.end(), { once: true });
  await ar.ended;
  overlay.hidden = true;
  return outcome;
}

/** The model's map as a small picture: near light, far dark (its values are an inverse depth). */
function drawMap(canvas: HTMLCanvasElement, map: ValueMap) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < map.data.length; i++) {
    min = Math.min(min, map.data[i]);
    max = Math.max(max, map.data[i]);
  }
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const v = sampleMap(map, (x + 0.5) / canvas.width, (y + 0.5) / canvas.height);
      const shade = Math.round((255 * (v - min)) / (max - min || 1));
      image.data.set([shade, shade, shade, 255], (y * canvas.width + x) * 4);
    }
  }
  ctx.putImageData(image, 0, 0);
}

function showResult(app: HTMLElement, { tape, walls, misses }: Outcome) {
  const check = checkWalls(
    walls.map((w) => w.floor.line),
    tape,
  );
  const seconds = walls.length ? walls.reduce((s, w) => s + w.photo.modelSeconds, 0) / walls.length : null;
  const report = JSON.stringify(
    {
      test: 'wallFromFloor',
      model: 'depth-anything-v2-small-uint8',
      input: { width: PHOTO_DEPTH.inputWidth, height: PHOTO_DEPTH.inputHeight },
      tape,
      walls,
      misses,
      check,
      userAgent: navigator.userAgent,
    },
    null,
    1,
  );
  const rows = walls
    .map((wall, i) => {
      const errors = tape.length
        ? tape
            .map((mark, j) => t('wallTest.markError', { meters: mark.meters, cm: signedCm(check.errors[i][j]) }))
            .join(' · ')
        : t('wallTest.noTape');
      const straight = t('wallTest.straight', { cm: cm(wall.floor.straightM) });
      return `<li><strong>${t('wallTest.result.measure', { n: i + 1 })}</strong>
        <span class="muted small">${errors} · ${straight}</span></li>`;
    })
    .join('');
  const lines = [
    check.spreadM !== null && check.angleSpreadDeg !== null
      ? t('wallTest.spread', { n: walls.length, cm: cm(check.spreadM), deg: check.angleSpreadDeg.toFixed(1) })
      : null,
    seconds !== null ? t('wallTest.seconds', { seconds: seconds.toFixed(1) }) : null,
    misses ? t('wallTest.misses', { n: misses }) : null,
  ]
    .filter((line): line is string => line !== null)
    .map((line) => `<p class="small">${line}</p>`)
    .join('');
  $(app, '[data-role=result]').innerHTML = `
    <section class="group">
      <h2 class="section-label">${t('arTest.result.title')}</h2>
      <div class="card">
        ${walls.length ? `<ol class="depth-marks">${rows}</ol>${lines}` : `<p>${t('wallTest.noWalls')}</p>`}
        <p><strong>${t(`wallTest.verdict.${check.verdict}`)}</strong></p>
        <button class="secondary" data-act="copy">${t('arTest.copy')}</button>
      </div>
    </section>`;
  $(app, '[data-act=copy]').addEventListener('click', () => {
    void navigator.clipboard.writeText(report).then(
      () => toast(t('arTest.copied')),
      () => toast(t('arTest.copyFailed'), true),
    );
  });
}

import { worldRay } from '../ar';
import { ArSession } from '../ar-session';
import { DepthModel, MODEL_BYTES } from '../depth-model';
import { depthVerdict, tapeError } from '../depth-probe';
import { floorAsMark, floorHeight, FLOOR_LINE, wallFromFloor, type PhotoTestMark } from '../floor-line';
import { $ } from '../html';
import { t } from '../i18n';
import { hitInPhoto, PHOTO_DEPTH, photoMark, photoTestStep, sampleMap, type ValueMap } from '../photo-depth';
import { href } from '../router';
import type { SurfaceHit } from '../surface';
import { frame, loadingLine, toast, topBar, withBusy } from '../ui';

/**
 * A test of depth measured from photos, for phones whose ARCore gives no depth: in an AR session
 * the user stands still facing a wall at about 1, 2 and 3 meters and taps Measure; the camera
 * picture goes through the depth model (`depth-model.ts`, on the phone) and is put in meters with
 * the AR hit tests of the same frame (`photo-depth.ts`), and the wall is also found where it meets
 * ARCore's floor (`floor-line.ts`), which needs no depth scale. Then the user types the tape's distance
 * for each mark and sees the error, the time the model took, and a verdict. Nothing is recorded
 * or sent; the numbers stay on the screen until copied. Thin: the numbers are worked out in
 * `photo-depth.ts` and `depth-probe.ts`.
 */

/** The step is rewritten this often (ms). */
const SHOW_MS = 300;
/** Floor hits kept from the session's frames for ARCore's floor height, the latest ones. */
const FLOOR_HITS_KEPT = 2000;
/** The steps shown before the test starts. */
const PREP_STEPS = ['photoTest.prep.1', 'photoTest.prep.2', 'photoTest.prep.3', 'photoTest.prep.4'] as const;

export async function showPhotoDepthTest(app: HTMLElement) {
  app.innerHTML = frame(
    'settings',
    `${topBar({ back: { href: href({ name: 'settings' }), label: t('settings.title') } })}
    <header class="page-head"><h1>${t('photoTest.title')}</h1></header>
    <main class="content">
      <p class="muted">${t('photoTest.intro')}</p>
      <div class="card" data-role="support">${loadingLine(t('arTest.checking'), 'muted')}</div>
      <div data-role="result"></div>
      <div id="photo-overlay" class="ar-overlay" hidden>
        <p class="ar-step" data-role="step" aria-live="polite"></p>
        <div class="depth-live">
          <canvas class="photo-map" width="45" height="100" aria-hidden="true" hidden></canvas>
          <p class="small" data-role="last"></p>
        </div>
        <div class="actions-row">
          <button class="primary" data-act="measure" hidden>${t('photoTest.measure')}</button>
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
  support.innerHTML = `<p>${t('photoTest.prep')}</p>
    <ol class="ar-prep">${PREP_STEPS.map((key) => `<li>${t(key)}</li>`).join('')}</ol>
    <button class="primary" data-act="load">${t('photoTest.load')}</button>`;
  let model: DepthModel | null = null;
  addEventListener('hashchange', () => model?.release(), { once: true });

  $(app, '[data-act=load]').addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    void withBusy(button, t('photoTest.downloading', { done: mb(0), total: mb(MODEL_BYTES) }), async () => {
      // The busy button holds the spinner and then the line saying what happens.
      const label = button.querySelector('span:not(.spinner)');
      try {
        model = await DepthModel.load((bytes, total) => {
          if (label) {
            label.textContent =
              bytes < total
                ? t('photoTest.downloading', { done: mb(bytes), total: mb(total) })
                : t('photoTest.preparing');
          }
        });
      } catch (error) {
        console.error('The depth model could not be loaded', error);
        toast(t('photoTest.loadFailed'), true);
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
            console.error('Photo depth test failed', error);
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

/** Runs one session until the user finishes it; returns the marks measured. */
async function runTest(app: HTMLElement, model: DepthModel): Promise<PhotoTestMark[]> {
  const overlay = $(app, '#photo-overlay');
  const stepLine = $(app, '[data-role=step]');
  const last = $(app, '[data-role=last]');
  const canvas = $<HTMLCanvasElement>(app, '.photo-map');
  const measure = $<HTMLButtonElement>(app, '[data-act=measure]');
  overlay.hidden = false;
  const ar = await ArSession.start(overlay);
  ar.trackSurfaces();
  const marks: PhotoTestMark[] = [];
  let measuring = false;
  let shown = 0;
  // The floor seen while walking, not only in the measured frame: its height is ARCore's best.
  const floorHits: SurfaceHit[] = [];

  const show = () => {
    const step = photoTestStep(ar.now !== null, marks.length, measuring);
    stepLine.textContent = t(step.key, step.values);
    measure.hidden = !step.canMeasure;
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

  measure.addEventListener('click', () => {
    const place = ar.now?.place;
    if (!place || measuring) return;
    measuring = true;
    show();
    void (async () => {
      try {
        const [shot, hit] = await Promise.all([
          ar.grab({ width: PHOTO_DEPTH.inputWidth, height: PHOTO_DEPTH.inputHeight }),
          ar.hitTest(worldRay(place, 0.5, 0.5)),
        ]);
        const hitM = hit ? (hitInPhoto(shot.place, hit)?.depthM ?? null) : null;
        const { map, seconds } = await model.run(shot.pixels, shot.width, shot.height);
        const floorY = floorHeight([...floorHits, ...shot.surface], shot.place.view[13]);
        const mark: PhotoTestMark = {
          ...photoMark(
            map,
            shot.place,
            shot.surface.map((h) => h.p),
            hitM,
            seconds,
          ),
          floorY,
          floor: floorY === null ? null : wallFromFloor(map, shot.place, floorY),
        };
        marks.push(mark);
        drawMap(canvas, map);
        canvas.hidden = false;
        last.textContent = markValues(mark);
        toast(t('arTest.depth.marked', { count: marks.length }));
      } catch (error) {
        console.error('A photo depth mark failed', error);
        toast(t('photoTest.measureFailed'), true);
      } finally {
        measuring = false;
        show();
      }
    })();
  });

  $(app, '[data-act=stop]').addEventListener('click', () => ar.end(), { once: true });
  await ar.ended;
  overlay.hidden = true;
  return marks;
}

/** A distance in whole centimeters, or a dash for none. */
const cmOrDash = (m: number | null) => (m === null ? '—' : String(Math.round(m * 100)));

/** Centimeters with one decimal, or a dash for none. */
const cmTenths = (m: number | null) => (m === null ? '—' : (m * 100).toFixed(1));

/** One mark's numbers: the photo's way, the floor's way, and the model's time. */
function markValues(mark: PhotoTestMark): string {
  const photo = t('photoTest.photoValues', {
    depth: cmOrDash(mark.depthM),
    flat: cmTenths(mark.flatM),
    used: mark.hitsUsed,
    found: mark.hitsFound,
  });
  const floor = mark.floor
    ? t('photoTest.floorValues', {
        depth: cmOrDash(mark.floor.distanceM),
        straight: cmTenths(mark.floor.straightM),
        used: mark.floor.used,
        columns: FLOOR_LINE.columns,
      })
    : t(mark.floorY === null ? 'photoTest.floorNone' : 'photoTest.floorNoLine');
  return t('photoTest.markValues', { photo, floor, seconds: mark.modelSeconds.toFixed(1) });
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

function showResult(app: HTMLElement, marks: PhotoTestMark[]) {
  const tapes: (number | null)[] = marks.map(() => null);
  const pairs = () => marks.map((mark, i) => ({ mark, tapeCm: tapes[i] }));
  const floorPairs = () => marks.map((mark, i) => ({ mark: floorAsMark(mark), tapeCm: tapes[i] }));
  const report = () =>
    JSON.stringify(
      {
        test: 'photoDepth',
        model: 'depth-anything-v2-small-uint8',
        input: { width: PHOTO_DEPTH.inputWidth, height: PHOTO_DEPTH.inputHeight },
        marks,
        tapesCm: tapes,
        verdict: depthVerdict(pairs()),
        floorVerdict: depthVerdict(floorPairs()),
        userAgent: navigator.userAgent,
      },
      null,
      1,
    );
  const list = marks
    .map(
      (mark, i) => `<li class="depth-mark">
        <p><strong>${t('arTest.depth.markName', { n: i + 1 })}</strong> <span class="muted small">${markValues(mark)}</span></p>
        <label class="field">${t('arTest.depth.tape')}
          <input type="number" inputmode="decimal" min="1" step="0.1" data-mark="${i}"></label>
        <p class="small" data-error="${i}"></p>
      </li>`,
    )
    .join('');
  $(app, '[data-role=result]').innerHTML = `
    <section class="group">
      <h2 class="section-label">${t('arTest.result.title')}</h2>
      <div class="card">
        ${marks.length ? `<ol class="depth-marks">${list}</ol><p data-role="verdict"></p><p data-role="floor-verdict"></p>` : `<p>${t('photoTest.noMarks')}</p>`}
        <button class="secondary" data-act="copy">${t('arTest.copy')}</button>
      </div>
    </section>`;
  if (marks.length) {
    const verdict = $(app, '[data-role=verdict]');
    const floorVerdict = $(app, '[data-role=floor-verdict]');
    const showVerdict = () => {
      verdict.textContent = t('photoTest.verdict.photo', {
        verdict: t(`arTest.depth.verdict.${depthVerdict(pairs())}`),
      });
      floorVerdict.textContent = t('photoTest.verdict.floor', {
        verdict: t(`arTest.depth.verdict.${depthVerdict(floorPairs())}`),
      });
    };
    showVerdict();
    app.querySelectorAll<HTMLInputElement>('input[data-mark]').forEach((input) => {
      input.addEventListener('input', () => {
        const i = Number(input.dataset.mark);
        const value = input.value.trim() ? Number(input.value) : NaN;
        tapes[i] = Number.isFinite(value) && value > 0 ? value : null;
        const photo = tapeError(marks[i], tapes[i]);
        const floor = tapeError(floorAsMark(marks[i]), tapes[i]);
        $(app, `[data-error="${i}"]`).textContent =
          tapes[i] === null ? '' : t('photoTest.errors', { photo: cmTenths(photo), floor: cmTenths(floor) });
        showVerdict();
      });
    });
  }
  $(app, '[data-act=copy]').addEventListener('click', () => {
    void navigator.clipboard.writeText(report()).then(
      () => toast(t('arTest.copied')),
      () => toast(t('arTest.copyFailed'), true),
    );
  });
}

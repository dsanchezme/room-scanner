/// <reference types="webxr" />
import { ArStats, arVerdict, testStep, type ArSummary } from '../ar-stats';
import {
  DepthMark,
  depthVerdict,
  gridPoints,
  readFrame,
  tapeError,
  type DepthFrame,
  type DepthMarkSummary,
} from '../depth-probe';
import { t } from '../i18n';
import { $ } from '../html';
import { href } from '../router';
import { frame, loadingLine, setToastHost, toast, topBar, withBusy } from '../ui';

/**
 * A test of the phone's AR tracking (ARCore through WebXR, Android Chrome), to decide whether a
 * capture mode without the scan mat is worth building: the user walks round a table for about
 * 20 seconds and the screen reports how often the phone knew where it was and how big the camera
 * picture is. Where the phone gives ARCore's depth (WebXR depth sensing), it also tests the depth:
 * the distance straight ahead from the depth and from a hit test, how flat a wall comes out, and
 * marks the user measures with a tape. Nothing is recorded or sent; the numbers stay on the
 * screen until copied. Thin: the numbers are worked out in `ar-stats.ts` and `depth-probe.ts`.
 */

/** The test stops by itself after this long: time to walk round a table and mark a few distances. */
const TEST_MS = 180_000;
/** The live numbers are written this often (ms). */
const SHOW_MS = 300;
/** A mark that gets no depth for this long is given up, so the button never stays stuck (ms). */
const MARK_TIMEOUT_MS = 5000;
/** The steps shown before the test starts. */
const PREP_STEPS = ['arTest.prep.1', 'arTest.prep.2', 'arTest.prep.3', 'arTest.prep.4'] as const;

export async function showArTest(app: HTMLElement) {
  app.innerHTML = frame(
    'settings',
    `${topBar({ back: { href: href({ name: 'settings' }), label: t('settings.title') } })}
    <header class="page-head"><h1>${t('arTest.title')}</h1></header>
    <main class="content">
      <p class="muted">${t('arTest.intro')}</p>
      <div class="card" data-role="support">${loadingLine(t('arTest.checking'), 'muted')}</div>
      <div data-role="result"></div>
      <div id="ar-overlay" class="ar-overlay" hidden>
        <p class="ar-step" data-role="step" aria-live="polite"></p>
        <p class="small" data-role="live"></p>
        <div class="depth-live" data-role="depth" hidden>
          <canvas class="depth-map" width="16" height="12" aria-hidden="true"></canvas>
          <p data-role="depth-line"></p>
        </div>
        <div class="actions-row">
          <button class="primary" data-act="mark" hidden>${t('arTest.depth.mark')}</button>
          <button class="secondary" data-act="stop">${t('arTest.stop')}</button>
        </div>
      </div>
    </main>`,
  );
  const support = $(app, '[data-role=support]');
  const xr = navigator.xr;
  const supported = xr ? await xr.isSessionSupported('immersive-ar').catch(() => false) : false;
  if (!supported) {
    support.innerHTML = `<p>${t('arTest.unsupported')}</p>`;
    return;
  }
  support.innerHTML = `<p>${t('arTest.supported')}</p>
    <ol class="ar-prep">${PREP_STEPS.map((key) => `<li>${t(key)}</li>`).join('')}</ol>
    <button class="primary" data-act="start">${t('arTest.start')}</button>`;
  $(app, '[data-act=start]').addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    void withBusy(button, t('arTest.starting'), async () => {
      try {
        const outcome = await runTest(xr!, app);
        showResult(app, outcome);
      } catch (error) {
        console.error('AR test failed', error);
        toast(t('arTest.failed'), true);
      }
    });
  });
}

/** What the depth test found: none when the phone gave no depth. */
interface DepthOutcome {
  /** The depth picture's size, and how it is given. */
  size: { width: number; height: number } | null;
  usage: string | null;
  format: string | null;
  marks: DepthMarkSummary[];
}

interface Outcome {
  summary: ArSummary;
  camera: { width: number; height: number } | null;
  features: string[];
  depth: DepthOutcome | null;
}

/** Runs one session: samples every frame until the user stops it, it ends, or `TEST_MS` passes. */
async function runTest(xr: XRSystem, app: HTMLElement): Promise<Outcome> {
  const overlay = $(app, '#ar-overlay');
  const stepLine = $(app, '[data-role=step]');
  const live = $(app, '[data-role=live]');
  const session = await xr.requestSession('immersive-ar', {
    requiredFeatures: ['local'],
    optionalFeatures: ['camera-access', 'dom-overlay', 'depth-sensing', 'hit-test'],
    domOverlay: { root: overlay },
    // Read on the CPU: the test needs a few hundred values a frame, not a texture.
    depthSensing: { usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'] },
  });
  // Only the overlay shows over the camera: messages go there until the session ends.
  setToastHost(overlay);
  session.addEventListener('end', () => setToastHost(null), { once: true });
  const enabled = (session as XRSession & { enabledFeatures?: string[] }).enabledFeatures ?? [];
  const depthOn = enabled.includes('depth-sensing');
  overlay.hidden = false;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { xrCompatible: true });
  if (!gl) throw new Error('WebGL 2 is not available');
  const layer = new XRWebGLLayer(session, gl);
  await session.updateRenderState({ baseLayer: layer });
  const space = await session.requestReferenceSpace('local');
  const viewer = await session.requestReferenceSpace('viewer');
  const hitSource = enabled.includes('hit-test')
    ? await session.requestHitTestSource?.({ space: viewer })?.catch(() => undefined)
    : undefined;
  const stats = new ArStats();
  const depth: DepthOutcome | null = depthOn
    ? {
        size: null,
        usage: session.depthUsage ?? null,
        format: session.depthDataFormat ?? null,
        marks: [],
      }
    : null;
  const depthLive = $(app, '[data-role=depth]');
  const depthLine = $(app, '[data-role=depth-line]');
  const depthMap = $<HTMLCanvasElement>(app, '.depth-map');
  const markButton = $<HTMLButtonElement>(app, '[data-act=mark]');
  depthLive.hidden = !depthOn;
  markButton.hidden = true;
  stepLine.textContent = t('arTest.step.locate');
  let marking: DepthMark | null = null;
  let markingSince = 0;
  let lastFrame: DepthFrame | null = null;
  const endMark = () => {
    marking = null;
    markButton.disabled = false;
    markButton.textContent = t('arTest.depth.mark');
  };
  markButton.addEventListener('click', () => {
    marking = new DepthMark();
    markingSince = performance.now();
    markButton.disabled = true;
    markButton.textContent = t('arTest.depth.marking');
  });
  const points = gridPoints();
  let camera: Outcome['camera'] = null;
  let lastShown = 0;

  const done = new Promise<void>((resolve) => session.addEventListener('end', () => resolve(), { once: true }));
  const stop = () => void session.end().catch(() => undefined);
  $(app, '[data-act=stop]').addEventListener('click', stop, { once: true });
  const timer = setTimeout(stop, TEST_MS);

  const onFrame = (time: number, xrFrame: XRFrame) => {
    session.requestAnimationFrame(onFrame);
    // Nothing is drawn: the camera shows through. The layer is still cleared every frame.
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pose = xrFrame.getViewerPose(space);
    const p = pose?.transform.position;
    stats.add({ time, position: p ? [p.x, p.y, p.z] : null, emulated: pose?.emulatedPosition ?? false });
    const view = pose?.views[0] as (XRView & { camera?: { width: number; height: number } }) | undefined;
    const cam = view?.camera;
    if (cam) camera = { width: cam.width, height: cam.height };
    if (depth && view) {
      const frame = readDepth(xrFrame, view, depth);
      if (frame) {
        lastFrame = frame;
        if (marking?.add(frame)) {
          depth.marks.push(marking.summary());
          endMark();
          toast(t('arTest.depth.marked', { count: depth.marks.length }));
        }
      }
      if (marking && performance.now() - markingSince > MARK_TIMEOUT_MS) {
        endMark();
        toast(t('arTest.depth.markFailed'), true);
      }
    }
    if (time - lastShown > SHOW_MS) {
      lastShown = time;
      const s = stats.summary();
      const step = testStep(s, depth && { marks: depth.marks.length, marking: marking !== null });
      stepLine.textContent = t(step.key, step.values);
      markButton.hidden = !step.canMark;
      live.textContent = t('arTest.live', {
        tracked: Math.round(s.trackedShare * 100),
        fps: Math.round(s.fps),
        seconds: Math.round(s.seconds),
      });
      if (depth && lastFrame) {
        depthLine.textContent = t('arTest.depth.live', {
          depth: cmOrDash(lastFrame.centerM),
          hit: cmOrDash(lastFrame.hitM),
          flat: lastFrame.flatM === null ? '—' : (lastFrame.flatM * 100).toFixed(1),
          valid: Math.round(lastFrame.validShare * 100),
        });
      }
    }
  };

  /** One frame's depth: the grid read off the CPU depth, drawn small, and the hit test straight ahead. */
  function readDepth(xrFrame: XRFrame, view: XRView, out: DepthOutcome): DepthFrame | null {
    let info: XRCPUDepthInformation | null | undefined;
    try {
      info = xrFrame.getDepthInformation(view);
    } catch {
      return null;
    }
    if (!info) return null;
    out.size = { width: info.width, height: info.height };
    const samples = points.map(([u, v]) => {
      const d = info.getDepthInMeters(u, v);
      return { u, v, d: Number.isFinite(d) && d > 0 ? d : 0 };
    });
    drawDepth(
      depthMap,
      samples.map((s) => s.d),
    );
    return readFrame(samples, view.projectionMatrix, hitAhead(xrFrame, view));
  }

  /** How far ahead (along the camera's axis) the hit test straight ahead lands; null without one. */
  function hitAhead(xrFrame: XRFrame, view: XRView): number | null {
    const hit = hitSource ? xrFrame.getHitTestResults(hitSource)[0] : undefined;
    const at = hit?.getPose(space)?.transform.position;
    if (!at) return null;
    const m = view.transform.matrix;
    const d = [at.x - m[12], at.y - m[13], at.z - m[14]];
    // The camera looks along −z of its frame: minus the third column.
    const ahead = -(d[0] * m[8] + d[1] * m[9] + d[2] * m[10]);
    return ahead > 0 ? ahead : null;
  }
  session.requestAnimationFrame(onFrame);
  await done;
  clearTimeout(timer);
  overlay.hidden = true;
  hitSource?.cancel();
  return { summary: stats.summary(), camera, features: [...enabled], depth };
}

/** A distance in whole centimeters, or a dash for none. */
const cmOrDash = (m: number | null) => (m === null ? '—' : String(Math.round(m * 100)));

/** The grid's depths as a tiny picture (near: light, far: dark, none: red), scaled up by CSS. */
function drawDepth(canvas: HTMLCanvasElement, depths: readonly number[]) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < canvas.width * canvas.height; i++) {
    const d = depths[i] ?? 0;
    // 0.5 m light to 5 m dark: the range ARCore measures best.
    const shade = Math.round(255 * (1 - Math.min(1, Math.max(0, (d - 0.5) / 4.5))));
    image.data.set(d > 0 ? [shade, shade, shade, 255] : [220, 38, 38, 255], i * 4);
  }
  ctx.putImageData(image, 0, 0);
}

function showResult(app: HTMLElement, { summary, camera, features, depth }: Outcome) {
  const verdict = arVerdict(summary, camera);
  const rows: [string, string][] = [
    [t('arTest.row.start'), summary.startSeconds === null ? '—' : `${summary.startSeconds.toFixed(1)} s`],
    [t('arTest.row.tracked'), `${Math.round(summary.trackedShare * 100)} %`],
    [t('arTest.row.fps'), summary.fps.toFixed(0)],
    [t('arTest.row.camera'), camera ? `${camera.width} × ${camera.height}` : t('arTest.row.cameraNone')],
    [t('arTest.row.path'), `${summary.pathMeters.toFixed(1)} m`],
    [t('arTest.row.jump'), `${Math.round(summary.largestJumpMeters * 100)} cm`],
    [t('arTest.row.losses'), String(summary.losses)],
    [t('arTest.row.seconds'), summary.seconds.toFixed(0)],
  ];
  // The tape the user measured each mark with (centimeters), as they type it.
  const tapes: (number | null)[] = (depth?.marks ?? []).map(() => null);
  const report = () =>
    JSON.stringify(
      {
        verdict,
        summary,
        camera,
        features,
        depth: depth && { ...depth, tapesCm: tapes, verdict: depthVerdict(pairs()) },
        userAgent: navigator.userAgent,
      },
      null,
      1,
    );
  const pairs = () => (depth?.marks ?? []).map((mark, i) => ({ mark, tapeCm: tapes[i] }));
  $(app, '[data-role=result]').innerHTML = `
    <section class="group">
      <h2 class="section-label">${t('arTest.result.title')}</h2>
      <div class="card">
        <p><strong>${t(`arTest.result.${verdict}`)}</strong></p>
        <dl class="ar-rows">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
        <button class="secondary" data-act="copy">${t('arTest.copy')}</button>
      </div>
    </section>
    ${depthSection(depth)}`;
  if (depth) {
    const verdictLine = $(app, '[data-role=depth-verdict]');
    const showVerdict = () => (verdictLine.textContent = t(`arTest.depth.verdict.${depthVerdict(pairs())}`));
    showVerdict();
    app.querySelectorAll<HTMLInputElement>('input[data-mark]').forEach((input) => {
      input.addEventListener('input', () => {
        const i = Number(input.dataset.mark);
        const value = input.value.trim() ? Number(input.value) : NaN;
        tapes[i] = Number.isFinite(value) && value > 0 ? value : null;
        const error = tapeError(depth.marks[i], tapes[i]);
        $(app, `[data-error="${i}"]`).textContent =
          error === null ? '' : t('arTest.depth.error', { cm: (error * 100).toFixed(1) });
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

/** The depth's results: its size, each mark with a field for the tape, and the verdict once a mark is measured. */
function depthSection(depth: DepthOutcome | null): string {
  if (!depth) {
    return `<section class="group"><h2 class="section-label">${t('arTest.depth.title')}</h2>
      <div class="card"><p>${t('arTest.depth.none')}</p></div></section>`;
  }
  const size = depth.size ? `${depth.size.width} × ${depth.size.height}` : t('arTest.row.cameraNone');
  const marks = depth.marks
    .map((m, i) => {
      const values = t('arTest.depth.markValues', {
        depth: cmOrDash(m.depthM),
        noise: cmOrDash(m.noiseM),
        hit: cmOrDash(m.hitM),
        flat: m.flatM === null ? '—' : (m.flatM * 100).toFixed(1),
        valid: Math.round(m.validShare * 100),
      });
      return `<li class="depth-mark">
        <p><strong>${t('arTest.depth.markName', { n: i + 1 })}</strong> <span class="muted small">${values}</span></p>
        <label class="field">${t('arTest.depth.tape')}
          <input type="number" inputmode="decimal" min="1" step="0.1" data-mark="${i}"></label>
        <p class="small" data-error="${i}"></p>
      </li>`;
    })
    .join('');
  return `<section class="group">
      <h2 class="section-label">${t('arTest.depth.title')}</h2>
      <div class="card">
        <dl class="ar-rows">
          <dt>${t('arTest.depth.size')}</dt><dd>${size}</dd>
          <dt>${t('arTest.depth.format')}</dt><dd>${depth.usage ?? '—'} · ${depth.format ?? '—'}</dd>
        </dl>
        ${marks ? `<ul class="depth-marks">${marks}</ul>` : `<p class="muted">${t('arTest.depth.noMarks')}</p>`}
        <p><strong data-role="depth-verdict"></strong></p>
      </div>
    </section>`;
}

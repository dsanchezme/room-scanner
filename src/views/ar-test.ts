/// <reference types="webxr" />
import { ArStats, arVerdict, type ArSummary } from '../ar-stats';
import { t } from '../i18n';
import { $ } from '../html';
import { href } from '../router';
import { frame, loadingLine, toast, topBar, withBusy } from '../ui';

/**
 * A test of the phone's AR tracking (ARCore through WebXR, Android Chrome), to decide whether a
 * capture mode without the scan mat is worth building: the user walks round a table for about
 * 20 seconds and the screen reports how often the phone knew where it was and how big the camera
 * picture is. Nothing is recorded or sent; the numbers stay on the screen until copied. Thin:
 * the numbers are worked out in `ar-stats.ts`.
 */

/** The test stops by itself after this long. */
const TEST_MS = 30_000;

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
        <p data-role="live">${t('arTest.how')}</p>
        <button class="secondary" data-act="stop">${t('arTest.stop')}</button>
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
  support.innerHTML = `<p>${t('arTest.supported')}</p><button class="primary" data-act="start">${t('arTest.start')}</button>`;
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

interface Outcome {
  summary: ArSummary;
  camera: { width: number; height: number } | null;
  features: string[];
}

/** Runs one session: samples every frame until the user stops it, it ends, or `TEST_MS` passes. */
async function runTest(xr: XRSystem, app: HTMLElement): Promise<Outcome> {
  const overlay = $(app, '#ar-overlay');
  const live = $(app, '[data-role=live]');
  const session = await xr.requestSession('immersive-ar', {
    requiredFeatures: ['local'],
    optionalFeatures: ['camera-access', 'dom-overlay'],
    domOverlay: { root: overlay },
  });
  overlay.hidden = false;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { xrCompatible: true });
  if (!gl) throw new Error('WebGL 2 is not available');
  const layer = new XRWebGLLayer(session, gl);
  await session.updateRenderState({ baseLayer: layer });
  const space = await session.requestReferenceSpace('local');
  const stats = new ArStats();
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
    const cam = (pose?.views[0] as (XRView & { camera?: { width: number; height: number } }) | undefined)?.camera;
    if (cam) camera = { width: cam.width, height: cam.height };
    if (time - lastShown > 500) {
      lastShown = time;
      const s = stats.summary();
      live.textContent = t('arTest.live', {
        tracked: Math.round(s.trackedShare * 100),
        fps: Math.round(s.fps),
        seconds: Math.round(s.seconds),
      });
    }
  };
  session.requestAnimationFrame(onFrame);
  await done;
  clearTimeout(timer);
  overlay.hidden = true;
  const features = (session as XRSession & { enabledFeatures?: string[] }).enabledFeatures ?? [];
  return { summary: stats.summary(), camera, features: [...features] };
}

function showResult(app: HTMLElement, { summary, camera, features }: Outcome) {
  const verdict = arVerdict(summary, camera);
  const rows: [string, string][] = [
    [t('arTest.row.tracked'), `${Math.round(summary.trackedShare * 100)} %`],
    [t('arTest.row.fps'), summary.fps.toFixed(0)],
    [t('arTest.row.camera'), camera ? `${camera.width} × ${camera.height}` : t('arTest.row.cameraNone')],
    [t('arTest.row.path'), `${summary.pathMeters.toFixed(1)} m`],
    [t('arTest.row.jump'), `${Math.round(summary.largestJumpMeters * 100)} cm`],
    [t('arTest.row.losses'), String(summary.losses)],
    [t('arTest.row.seconds'), summary.seconds.toFixed(0)],
  ];
  const report = JSON.stringify({ verdict, summary, camera, features, userAgent: navigator.userAgent }, null, 1);
  $(app, '[data-role=result]').innerHTML = `
    <section class="group">
      <h2 class="section-label">${t('arTest.result.title')}</h2>
      <div class="card">
        <p><strong>${t(`arTest.result.${verdict}`)}</strong></p>
        <dl class="ar-rows">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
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

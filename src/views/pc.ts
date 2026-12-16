import { getRoom, listModels, saveModel, uid } from '../db';
import { DriveClient, type DriveCapture, type DriveModel } from '../drive';
import { ENGINE_ABOUT, ENGINE_DOWNLOAD, engineFolders, type EngineHealth } from '../engine-client';
import { readGlb } from '../glb';
import { getAccessToken, hasToken, isGoogleConfigured, wantsGoogle } from '../google-auth';
import { t } from '../i18n';
import { escapeHtml, $ } from '../html';
import { resultFromGlbJson } from '../model-format';
import { capturesToProcess, isRunActive, pcRuns, type PcRun } from '../pc-queue';
import { href } from '../router';
import { frame, icons, toast, topBar } from '../ui';
import { formatDate, runText } from './common';
import {
  autoEnabled,
  engine,
  engineKnown,
  forgetFailure,
  loopbackPermission,
  probeEngine,
  processDrive,
  setAuto,
} from './pc-runner';

/**
 * "Process on this PC": the engine's state (or how to install it), the captures waiting in
 * Google Drive with a button each, automatic mode, the models on this device, and opening a
 * .glb file. Reached from Settings and from a space's Process screen.
 */

export async function showPc(app: HTMLElement) {
  app.innerHTML = frame(
    'settings',
    `${topBar({ back: { href: href({ name: 'settings' }), label: t('settings.title') } })}
    <header class="page-head"><h1>${t('pc.title')}</h1></header>
    <main class="content">
      <section class="group">
        <h2 class="section-label">${t('engine.title')}</h2>
        <div class="card" data-role="engine"><span class="muted small">${t('engine.checking')}</span></div>
      </section>
      <section class="group" data-role="drive-section" hidden>
        <h2 class="section-label">${t('pc.drive')}</h2>
        <div data-role="auto"></div>
        <div data-role="captures"></div>
      </section>
      <section class="group">
        <h2 class="section-label">${t('pc.models')}</h2>
        <ul class="model-list" data-role="models"></ul>
        <label class="card send-card file-card"><span class="grow"><strong>${t('pc.openFile')}</strong><span class="muted small">${t('pc.openFile.hint')}</span></span>
          <span class="secondary button-like">${icons.cube()}</span>
          <input type="file" accept=".glb,model/gltf-binary" data-act="open-file" class="visually-hidden"></label>
      </section>
    </main>`,
  );

  void renderModels(app);
  $<HTMLInputElement>(app, '[data-act=open-file]').addEventListener('change', (e) => void openFile(e));
  const stop = pcRuns.subscribe(() => {
    if (!app.querySelector('[data-role=captures]')) return stop();
    void renderCaptures(app, false);
    void renderModels(app);
  });
  addEventListener('hashchange', stop, { once: true });

  if (engineKnown()) await connect(app);
  else renderEngine(app, null, false);
}

async function connect(app: HTMLElement) {
  const health = await probeEngine();
  const blocked = !health && (await loopbackPermission()) === 'denied';
  renderEngine(app, health, blocked);
  if (health) {
    $(app, '[data-role=drive-section]').hidden = false;
    renderAuto(app, health);
    await renderCaptures(app);
  }
}

function renderEngine(app: HTMLElement, health: EngineHealth | null, blocked: boolean) {
  const card = $(app, '[data-role=engine]');
  if (health) {
    const missing = !health.tools.colmap || !health.tools.openmvs;
    card.innerHTML = `<span class="option-head">${icons.pc()}<strong class="grow">${escapeHtml(t('engine.connected', { version: health.version }))}</strong><span class="chip chip-measured">${t('engine.ok')}</span></span>
      <span class="muted small">${escapeHtml(health.gpu ? t('engine.gpu', { name: health.gpu }) : t('engine.cpu'))}</span>
      ${missing ? `<p class="warning-text small">${t('engine.toolsMissing')}</p>` : ''}
      <p class="muted small">${escapeHtml(t('pc.inbox', engineFolders(health)))}</p>`;
    return;
  }
  card.innerHTML = `<p class="small">${t(blocked ? 'engine.blocked' : 'engine.notFound')}</p>
    <a class="primary" href="${ENGINE_DOWNLOAD}" rel="noopener">${icons.download()} ${t('engine.install')}</a>
    <p class="muted small">${t('engine.install.hint')} <a href="${ENGINE_ABOUT}" target="_blank" rel="noopener">${t('engine.about')}</a></p>
    <button class="secondary" data-act="connect">${t('engine.connect')}</button>
    <p class="muted small">${t('engine.connect.hint')}</p>`;
  $(card, '[data-act=connect]').addEventListener('click', () => void connect(app));
}

/**
 * Automatic mode. An engine with its own Google sign-in does it by itself, whenever the PC is
 * on; otherwise (an older engine, or one built without an OAuth client) the app does it while
 * it is open, with the app's own Google token.
 */
function renderAuto(app: HTMLElement, health: EngineHealth) {
  const box = app.querySelector<HTMLElement>('[data-role=auto]');
  if (!box) return;
  const google = health.google;
  if (!google?.configured) {
    box.innerHTML = `<label class="switch-row card"><span class="grow"><strong>${t('pc.auto')}</strong><span class="muted small">${t('pc.auto.hint')}</span></span>
      <input type="checkbox" role="switch" data-act="auto" ${autoEnabled() ? 'checked' : ''}></label>`;
    $<HTMLInputElement>(box, '[data-act=auto]').addEventListener('change', (e) => void toggleAppAuto(app, e));
    return;
  }
  if (google.connected) {
    const on = google.email ? t('pc.engineAuto.on', { email: google.email }) : t('pc.engineAuto.onNoEmail');
    box.innerHTML = `<div class="card"><span class="option-head"><strong class="grow">${t('pc.engineAuto')}</strong><span class="chip chip-measured">ON</span></span>
      <span class="muted small">${escapeHtml(on)}</span>
      ${google.syncError ? `<p class="warning-text small">${t('pc.engineAuto.syncError')}</p>` : ''}
      <button class="ghost" data-act="engine-google-off">${t('pc.engineAuto.off')}</button></div>`;
    $(box, '[data-act=engine-google-off]').addEventListener('click', async () => {
      try {
        await engine.googleDisconnect();
      } catch {
        toast(t('pc.engineAuto.failed'), true);
      }
      const fresh = await probeEngine();
      if (fresh) renderAuto(app, fresh);
    });
    return;
  }
  box.innerHTML = `<div class="card"><strong>${t('pc.engineAuto')}</strong>
    <span class="muted small">${t('pc.engineAuto.hint')}</span>
    ${google.problem === 'revoked' ? `<p class="warning-text small">${t('pc.engineAuto.revoked')}</p>` : ''}
    <button class="primary" data-act="engine-google">${t('pc.engineAuto.connect')}</button>
    <p class="muted small" data-role="engine-google-wait" hidden>${t('pc.engineAuto.waiting')}</p></div>`;
  $(box, '[data-act=engine-google]').addEventListener('click', () => void connectEngineGoogle(app, box));
}

/** Opens Google's sign-in for the engine in a new tab and waits for the engine to report it. */
async function connectEngineGoogle(app: HTMLElement, box: HTMLElement) {
  const tab = window.open('', '_blank'); // now, while the click allows a new tab
  try {
    const url = await engine.googleStart();
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else {
      location.href = url; // tabs blocked: go there in this one; Google comes back to the engine
    }
  } catch {
    tab?.close();
    toast(t('pc.engineAuto.failed'), true);
    return;
  }
  $(box, '[data-role=engine-google-wait]').hidden = false;
  const until = Date.now() + 5 * 60 * 1000;
  while (Date.now() < until && box.isConnected) {
    await new Promise((r) => setTimeout(r, 3000));
    const health = await probeEngine();
    if (health?.google?.connected) {
      setAuto(false); // the engine does it now; the app need not
      renderAuto(app, health);
      return;
    }
  }
}

/** The app's own automatic mode (no engine sign-in available). */
async function toggleAppAuto(app: HTMLElement, e: Event) {
  const input = e.target as HTMLInputElement;
  const on = input.checked;
  if (on && isGoogleConfigured()) {
    try {
      await getAccessToken(); // from this click: Google's popup needs it
    } catch {
      input.checked = false;
      toast(t('drive.failed'), true);
      return;
    }
  }
  setAuto(on);
  void renderCaptures(app);
}

/** Lists Drive captures and their state. `fetch` false re-renders from the last listing. */
let last: { captures: DriveCapture[]; models: DriveModel[] } | null = null;

async function renderCaptures(app: HTMLElement, fetch = true) {
  const box = app.querySelector<HTMLElement>('[data-role=captures]');
  if (!box) return;
  if (!isGoogleConfigured()) {
    box.innerHTML = '';
    return;
  }
  if (!wantsGoogle() || (!hasToken() && fetch && !last)) {
    box.innerHTML = `<div class="card send-card"><span class="grow muted small">${t('pc.drive.signIn')}</span>
      <button class="primary" data-act="drive-in">${t(wantsGoogle() ? 'pc.refresh' : 'pc.drive.connect')}</button></div>`;
    $(box, '[data-act=drive-in]').addEventListener('click', async () => {
      try {
        await getAccessToken();
        await renderCaptures(app);
      } catch {
        toast(t('drive.failed'), true);
      }
    });
    return;
  }
  if (fetch || !last) {
    try {
      const drive = new DriveClient(getAccessToken);
      const [captures, models] = await Promise.all([drive.listCaptures(), drive.listModels()]);
      last = { captures, models };
    } catch (error) {
      console.error('Could not list Drive captures', error);
      toast(t('drive.failed'), true);
      return;
    }
  }
  const { captures, models } = last!;
  const pending = new Set(capturesToProcess(captures, models).map((c) => c.id));
  const newest = [...captures].sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
  box.innerHTML = `${
    newest.length ? '' : `<p class="empty">${t('pc.empty')}</p>`
  }<ul class="capture-list">${newest.map((c) => captureRow(c, pending.has(c.id), pcRuns.get(c.roomId))).join('')}</ul>
    <button class="ghost" data-act="refresh">${t('pc.refresh')}</button>`;
  $(box, '[data-act=refresh]').addEventListener('click', () => void renderCaptures(app));
  box.querySelectorAll<HTMLButtonElement>('[data-process]').forEach((button) =>
    button.addEventListener('click', () => {
      const capture = captures.find((c) => c.id === button.dataset.process);
      if (!capture) return;
      forgetFailure(capture);
      void processDrive(capture, captureName(capture));
    }),
  );
}

const captureName = (c: DriveCapture) => c.name.replace(/^capture-/, '').replace(/\.zip$/i, '');

function captureRow(capture: DriveCapture, pending: boolean, run: PcRun | undefined): string {
  const active = isRunActive(run);
  const state = run && (active || run.phase === 'failed') ? runText(run) : pending ? '' : t('pc.upToDate');
  const action = active
    ? `<progress max="1" value="${run!.progress}"></progress>`
    : pending || run?.phase === 'failed'
      ? `<button class="secondary" data-process="${escapeHtml(capture.id)}">${t(run?.phase === 'failed' ? 'pc.retry' : 'pc.process')}</button>`
      : `<a class="chip-button" href="${href({ name: 'view', id: capture.roomId })}">${t('pc.view')}</a>`;
  return `<li class="card send-card"><span class="grow"><strong>${escapeHtml(captureName(capture))}</strong>
    <span class="muted small">${escapeHtml(formatDate(Date.parse(capture.modifiedTime)))}${state ? ` · ${escapeHtml(state)}` : ''}</span></span>
    ${action}</li>`;
}

async function renderModels(app: HTMLElement) {
  const list = app.querySelector<HTMLElement>('[data-role=models]');
  if (!list) return;
  const models = await listModels();
  const rows = await Promise.all(
    models.map(async (m) => {
      const room = await getRoom(m.roomId);
      const name = room?.name ?? (m.result.roomName || t('viewer.title'));
      return `<li><a class="card send-card" href="${href({ name: 'view', id: m.roomId })}">${icons.cube()}
        <span class="grow"><strong>${escapeHtml(name)}</strong><span class="muted small">${escapeHtml(formatDate(m.receivedAt))}</span></span>${icons.chevron()}</a></li>`;
    }),
  );
  list.innerHTML = rows.length ? rows.join('') : `<li class="muted small">${t('pc.models.empty')}</li>`;
}

/** Opens a .glb from disk: ours keeps its measurements; any other gets everything PENDING. */
async function openFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const { json } = readGlb(new Uint8Array(await file.arrayBuffer()));
    const result = resultFromGlbJson(json, `file-${uid()}`, file.name.replace(/\.glb$/i, ''));
    const glb = new Blob([file], { type: 'model/gltf-binary' });
    await saveModel({
      roomId: result.roomId,
      glb,
      result,
      objects: result.objects,
      receivedAt: Date.now(),
      source: 'file',
    });
    location.hash = href({ name: 'view', id: result.roomId });
  } catch (error) {
    console.error('Could not open the model file', error);
    toast(t('pc.openFile.failed'), true);
  }
}

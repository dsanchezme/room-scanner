import type { EngineHealth } from '../engine-client';
import { t } from '../i18n';
import { escapeHtml, $ } from '../html';
import { toast } from '../ui';
import { engine, probeEngine, setAuto } from './pc-runner';

/**
 * The engine's own Google connection, shown both in Settings and on "Process on this PC". The
 * engine signs in to Google separately from the app (so it keeps working with the app closed);
 * this card says so, shows whether it is connected and connects or disconnects it.
 * `health.google.configured` must be true.
 */
export function renderEngineGoogle(box: HTMLElement, health: EngineHealth) {
  const google = health.google;
  if (!google) return;
  if (google.connected) {
    const on = google.email ? t('pc.engineAuto.on', { email: google.email }) : t('pc.engineAuto.onNoEmail');
    box.innerHTML = `<div class="card"><span class="option-head"><strong class="grow">${t('pc.engineAuto')}</strong><span class="chip chip-measured">${t('pc.engineAuto.chipOn')}</span></span>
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
      if (fresh) renderEngineGoogle(box, fresh);
    });
    return;
  }
  box.innerHTML = `<div class="card"><span class="option-head"><strong class="grow">${t('pc.engineAuto')}</strong><span class="chip chip-pending">${t('pc.engineAuto.chipOff')}</span></span>
    <span class="muted small">${t('pc.engineAuto.hint')}</span>
    <span class="muted small">${t('pc.engineAuto.separate')}</span>
    ${google.problem === 'revoked' ? `<p class="warning-text small">${t('pc.engineAuto.revoked')}</p>` : ''}
    <button class="primary" data-act="engine-google">${t('pc.engineAuto.connect')}</button>
    <p class="muted small" data-role="engine-google-wait" hidden>${t('pc.engineAuto.waiting')}</p></div>`;
  $(box, '[data-act=engine-google]').addEventListener('click', () => void connect(box));
}

/** Opens Google's sign-in for the engine in a new tab and waits for the engine to report it. */
async function connect(box: HTMLElement) {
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
      renderEngineGoogle(box, health);
      return;
    }
  }
}

import { getLocale, setLocale, t, type Locale } from '../i18n';
import { getAccessToken, isGoogleConfigured, signOut, wantsGoogle } from '../google-auth';
import { $ } from '../html';
import { isDeveloper, setDeveloper } from '../dev';
import { frame, icons, loadingLine, spinner, toast, withBusy } from '../ui';
import { href } from '../router';
import { formatBytes } from '../format';
import { autoSaveOn, setAutoSave } from './auto-save';
import { needsDriveOrganizing, organizeDrive } from './upload-status';
import { ensureSync, syncState } from './sync-runner';
import { formatDate, formatDateTime } from './common';
import { renderEngineGoogle } from './engine-google';
import { engineKnown, probeEngine } from './pc-runner';

/** Settings tab: language, Google Drive connection, storage used. Plus the two planned tabs. */

export async function showSettings(app: HTMLElement, rerender: () => void) {
  const locale = getLocale();
  const languages: [Locale, string][] = [
    ['es', 'Español'],
    ['en', 'English'],
  ];
  app.innerHTML = frame(
    'settings',
    `<header class="page-head"><h1>${t('settings.title')}</h1></header>
    <main class="content">
      <section class="group">
        <h2 class="section-label" id="lang-label">${t('settings.language')}</h2>
        <div class="segmented" role="radiogroup" aria-labelledby="lang-label">${languages
          .map(
            ([code, name]) =>
              `<button role="radio" lang="${code}" aria-checked="${code === locale}" data-locale="${code}">${name}</button>`,
          )
          .join('')}</div>
      </section>
      <section class="group">
        <h2 class="section-label">${t('settings.drive')}</h2>
        <div class="card send-card">${driveRow()}</div>
        ${isGoogleConfigured() && wantsGoogle() ? autoSaveRow() + syncRow() : ''}
        ${isGoogleConfigured() && wantsGoogle() && needsDriveOrganizing() ? organizeRow() : ''}
      </section>
      <section class="group">
        <h2 class="section-label">${t('settings.engine')}</h2>
        <div data-role="engine-google"></div>
        <a class="card send-card" href="${href({ name: 'pc' })}">${icons.pc()}<strong class="grow">${t('engine.open')}</strong>${icons.chevron()}</a>
      </section>
      <section class="group">
        <h2 class="section-label">${t('settings.storage')}</h2>
        <div class="card storage" data-role="storage"><span class="muted small">${t('settings.storage.hint')}</span></div>
      </section>
      <details class="group dev-options" ${isDeveloper() ? 'open' : ''}>
        <summary class="section-label">${t('settings.dev')}</summary>
        <label class="card send-card"><span class="grow"><strong>${t('settings.dev.on')}</strong><span class="muted small">${t('settings.dev.hint')}</span></span>
          <input type="checkbox" class="switch" data-act="dev" ${isDeveloper() ? 'checked' : ''}></label>
        ${isDeveloper() ? `<a class="card send-card" href="${href({ name: 'arTest' })}"><strong class="grow">${t('settings.arTest')}</strong>${icons.chevron()}</a>` : ''}
        ${isDeveloper() ? `<a class="card send-card" href="${href({ name: 'photoDepthTest' })}"><strong class="grow">${t('settings.photoDepthTest')}</strong>${icons.chevron()}</a>` : ''}
        ${isDeveloper() ? `<a class="card send-card" href="${href({ name: 'edgeTest' })}"><strong class="grow">${t('settings.edgeTest')}</strong>${icons.chevron()}</a>` : ''}
        ${isDeveloper() ? `<a class="card send-card" href="${href({ name: 'multiViewTest' })}"><strong class="grow">${t('settings.multiViewTest')}</strong>${icons.chevron()}</a>` : ''}
      </details>
      <p class="about">${t('settings.about')}</p>
      <p class="about" data-role="build">${t('settings.build', {
        version: __APP_VERSION__,
        commit: __APP_BUILD__.commit,
        date: formatDate(__APP_BUILD__.time),
      })}</p>
    </main>`,
  );

  app.querySelector<HTMLInputElement>('[data-act=dev]')?.addEventListener('change', (e) => {
    setDeveloper((e.currentTarget as HTMLInputElement).checked);
    rerender();
  });
  app.querySelectorAll<HTMLButtonElement>('[data-locale]').forEach((button) =>
    button.addEventListener('click', () => {
      setLocale(button.dataset.locale as Locale);
      rerender();
    }),
  );
  app
    .querySelector<HTMLInputElement>('[data-act=auto-save]')
    ?.addEventListener('change', (e) => setAutoSave((e.currentTarget as HTMLInputElement).checked));
  app.querySelector<HTMLButtonElement>('[data-act=google-out]')?.addEventListener('click', async (e) => {
    await withBusy(e.currentTarget as HTMLButtonElement, t('settings.drive.disconnecting'), signOut);
    toast(t('settings.drive.disconnected'));
    rerender();
  });
  app.querySelector<HTMLButtonElement>('[data-act=google-in]')?.addEventListener('click', async (e) => {
    try {
      // consent popup: needs this click
      await withBusy(e.currentTarget as HTMLButtonElement, t('settings.drive.connecting'), getAccessToken);
      rerender();
      await organizeDrive().catch((error) => console.error('Organizing Drive failed', error));
    } catch (error) {
      console.error('Google sign-in failed', error);
      toast(t('drive.failed'), true);
    }
  });
  app.querySelector<HTMLButtonElement>('[data-act=sync]')?.addEventListener('click', async (e) => {
    try {
      await withBusy(e.currentTarget as HTMLButtonElement, t('sync.running'), async () => {
        await getAccessToken(); // may open Google's popup: needs this click
        await ensureSync();
      });
    } catch (error) {
      console.error('Google sign-in failed', error);
    }
    if (syncState().phase === 'failed') toast(t(syncFailure()), true);
    rerender();
  });
  app.querySelector<HTMLButtonElement>('[data-act=organize]')?.addEventListener('click', async (e) => {
    try {
      const moved = await withBusy(e.currentTarget as HTMLButtonElement, t('settings.organize.running'), async () => {
        await getAccessToken(); // may open Google's popup: needs this click
        return organizeDrive();
      });
      if (!moved) toast(t('settings.organize.nothing'));
      rerender();
    } catch (error) {
      console.error('Organizing Drive failed', error);
      toast(t('drive.failed'), true);
    }
  });
  void showStorage($(app, '[data-role=storage]'));
  void showEngineGoogle($(app, '[data-role=engine-google]'));
}

/**
 * On a PC whose engine this browser has reached before: the engine's own Google connection,
 * next to the app's, so the two sign-ins are not confused. Silent elsewhere (phones never
 * contact the engine).
 */
async function showEngineGoogle(slot: HTMLElement) {
  if (!engineKnown()) return;
  slot.innerHTML = loadingLine(t('engine.checking'), 'card');
  const health = await probeEngine();
  if (!slot.isConnected) return;
  if (!health?.google?.configured) {
    slot.innerHTML = '';
    return;
  }
  renderEngineGoogle(slot, health);
}

function syncFailure() {
  return syncState().error === 'newerApp' ? 'sync.failed.newerApp' : 'sync.failed.drive';
}

/** Projects synced across devices: when this device last synced, and a button to sync now. */
function syncRow() {
  const { phase, lastSyncedAt } = syncState();
  const status =
    phase === 'syncing'
      ? t('sync.running')
      : phase === 'failed'
        ? t(syncFailure())
        : lastSyncedAt
          ? t('sync.last', { date: formatDateTime(lastSyncedAt) })
          : t('sync.never');
  return `<div class="card send-card">
      <span class="grow"><strong>${t('sync.title')}</strong><span class="muted small${phase === 'syncing' ? ' loading-line' : ''}">${phase === 'syncing' ? spinner() : ''}${status}</span></span>
      <button class="secondary" data-act="sync"${phase === 'syncing' ? ' disabled' : ''}>${t('sync.now')}</button>
    </div>`;
}

/** Whether each capture goes to Drive by itself when it ends. */
function autoSaveRow() {
  return `<label class="card send-card"><span class="grow"><strong>${t('autoSave.title')}</strong><span class="muted small">${t('autoSave.hint')}</span></span>
      <input type="checkbox" class="switch" data-act="auto-save" ${autoSaveOn() ? 'checked' : ''}></label>`;
}

/** One-time offer to move zips saved before project folders existed. */
function organizeRow() {
  return `<div class="card send-card">
      <span class="grow"><strong>${t('settings.organize')}</strong><span class="muted small">${t('settings.organize.hint')}</span></span>
      <button class="secondary" data-act="organize">${t('settings.organize.run')}</button>
    </div>`;
}

function driveRow() {
  if (!isGoogleConfigured()) {
    return `<span class="grow"><strong>${t('settings.drive.notConnected')}</strong><span class="muted small">${t('settings.drive.unavailable')}</span></span>`;
  }
  const connected = wantsGoogle();
  return `<span class="grow"><strong>${t(connected ? 'settings.drive.connected' : 'settings.drive.notConnected')}</strong><span class="muted small">${t('settings.drive.hint')}</span></span>
    <button class="secondary" data-act="${connected ? 'google-out' : 'google-in'}">${t(connected ? 'settings.drive.disconnect' : 'settings.drive.connect')}</button>`;
}

/** Real numbers from the browser, or a note that it does not report them. Never a guess. */
async function showStorage(slot: HTMLElement) {
  const estimate = await navigator.storage?.estimate?.().catch(() => null);
  if (!slot.isConnected) return;
  if (!estimate?.usage || !estimate.quota) {
    slot.insertAdjacentHTML('afterbegin', `<span>${t('settings.storage.unknown')}</span>`);
    return;
  }
  const locale = getLocale();
  const share = Math.min(100, (estimate.usage / estimate.quota) * 100);
  slot.insertAdjacentHTML(
    'afterbegin',
    `<span>${t('settings.storage.used', { used: formatBytes(estimate.usage, locale), quota: formatBytes(estimate.quota, locale) })}</span>
     <span class="meter" aria-hidden="true"><span style="width:${Math.max(1, share).toFixed(1)}%"></span></span>`,
  );
}

/** A tab whose feature is planned: what it will do, clearly marked as coming soon. */
export function showComingSoon(app: HTMLElement) {
  const title = t('measureTool.title');
  const text = t('measureTool.soon');
  app.innerHTML = frame(
    'measure',
    `<header class="page-head"><h1>${title}</h1></header>
    <main class="content">
      <div class="soon">
        <span class="soon-icon">${icons.measure()}</span>
        <span class="chip chip-neutral">${t('common.comingSoon')}</span>
        <p>${text}</p>
      </div>
    </main>`,
  );
}

import { t, type MessageKey } from './i18n';
import { href, type Tab } from './router';
import { escapeHtml } from './html';

/**
 * Shared building blocks for the screens: icons, the app frame with its tab bar (side rail on
 * wide screens), the top bar, bottom sheets, the "⋯" menu and toasts. Markup only, no app logic.
 */

const svg = (body: string, size = 24) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  projects: () => svg('<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>'),
  objects: () => svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  measure: () => svg('<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>'),
  settings: () =>
    svg(
      '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    ),
  back: () => svg('<path d="M15 5l-7 7 7 7"/>', 22),
  chevron: () => svg('<path d="M9 5l7 7-7 7"/>', 18),
  close: () => svg('<path d="M6 6l12 12M18 6L6 18"/>', 22),
  plus: () => svg('<path d="M12 5v14M5 12h14"/>', 20),
  more: () =>
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  pin: () => svg('<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>', 20),
  check: () => svg('<path d="M5 12l5 5 9-10"/>', 16),
  phone: () => svg('<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>'),
  pc: () => svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>'),
  cube: () => svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>', 20),
  download: () => svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', 20),
  camera: () =>
    svg(
      '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M7 12h10"/>',
      22,
    ),
};

const TABS: { tab: Tab; label: MessageKey }[] = [
  { tab: 'projects', label: 'nav.projects' },
  { tab: 'objects', label: 'nav.objects' },
  { tab: 'measure', label: 'nav.measure' },
  { tab: 'settings', label: 'nav.settings' },
];

/** Tab bar on phones; the same element becomes a side rail on wide screens (CSS). */
export function tabBar(active: Tab): string {
  const links = TABS.map(({ tab, label }) => {
    const current = tab === active ? ' aria-current="page"' : '';
    return `<a class="tab" href="${href({ name: tab } as { name: Tab })}"${current}>${icons[tab]()}<span>${t(label)}</span></a>`;
  }).join('');
  return `<nav class="tabbar" aria-label="${t('nav.sections')}"><span class="rail-title">${t('app.title')}</span>${links}</nav>`;
}

/** The frame every tab screen sits in: content plus the tab bar. */
export function frame(active: Tab, content: string): string {
  return `<div class="frame">${tabBar(active)}<div class="screen">${content}</div></div>`;
}

export interface TopBarOptions {
  back?: { href: string; label: string };
  /** Shows the "⋯" button (handled with `bindMenu`). */
  menu?: boolean;
  /** Extra text on the right, e.g. "Saved automatically". */
  aside?: string;
}

export function topBar({ back, menu, aside }: TopBarOptions): string {
  const left = back
    ? `<a class="back" href="${back.href}">${icons.back()}<span>${escapeHtml(back.label)}</span></a>`
    : '<span></span>';
  const right = menu
    ? `<button class="icon-button" data-act="menu" aria-label="${t('common.more')}" aria-haspopup="menu">${icons.more()}</button>`
    : (aside ?? '');
  return `<div class="topbar">${left}${right}</div>`;
}

/** A status chip: MEASURED (with value), ESTIMATED or PENDING. Never shows an invented value. */
export function measureChip(valueCm: number | null): string {
  return valueCm == null
    ? `<span class="chip chip-pending">${t('chip.pending')}</span>`
    : `<span class="chip chip-measured">${t('chip.measured')} · ${valueCm} ${t('measures.unit')}</span>`;
}

/** A dimension of a processed model: taped (MEASURED), from the model (ESTIMATED) or PENDING. */
export function dimensionChip(dim: { valueCm: number | null; status: 'MEASURED' | 'ESTIMATED' | 'PENDING' }): string {
  if (dim.valueCm == null || dim.status === 'PENDING')
    return `<span class="chip chip-pending">${t('chip.pending')}</span>`;
  const cls = dim.status === 'MEASURED' ? 'chip-measured' : 'chip-estimated';
  const label = t(dim.status === 'MEASURED' ? 'chip.measured' : 'chip.estimated');
  return `<span class="chip ${cls}">${label} · ${dim.valueCm} ${t('measures.unit')}</span>`;
}

/** Four small bars: how many of a space's steps are done. */
export function stepBars(filled: number, tone: 'done' | 'active' | 'warn' | 'none'): string {
  return `<span class="bars" aria-hidden="true">${[0, 1, 2, 3]
    .map((i) => `<span class="${i < filled ? `bar-${tone}` : ''}"></span>`)
    .join('')}</span>`;
}

/**
 * Opens a bottom sheet with the given inner HTML. Returns the sheet element and a `close()`.
 * Clicking the backdrop or pressing Escape closes it.
 */
export function openSheet(
  html: string,
  label: string,
  onClose?: () => void,
  /** Where to put it: the page, or an element shown over the AR camera (`ar-session.ts`). */
  parent: HTMLElement = document.body,
): { sheet: HTMLElement; close: () => void } {
  const backdrop = document.createElement('div');
  backdrop.className = 'backdrop';
  backdrop.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(label)}"><span class="grabber" aria-hidden="true"></span>${html}</div>`;
  const sheet = backdrop.querySelector<HTMLElement>('.sheet')!;
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.remove();
    removeEventListener('keydown', onKey);
    removeEventListener('hashchange', close);
    onClose?.();
  };
  backdrop.addEventListener('click', (e) => e.target === backdrop && close());
  sheet.querySelectorAll('[data-act=cancel]').forEach((el) => el.addEventListener('click', close));
  addEventListener('keydown', onKey);
  addEventListener('hashchange', close);
  parent.append(backdrop);
  sheet.querySelector<HTMLElement>('input, button, a')?.focus();
  return { sheet, close };
}

export interface MenuItem {
  label: string;
  danger?: boolean;
  run: () => void | Promise<void>;
}

/** Wires the top bar's "⋯" button to a small popup menu. */
export function bindMenu(root: ParentNode, items: MenuItem[]) {
  const button = root.querySelector<HTMLButtonElement>('[data-act=menu]');
  if (!button) return;
  button.addEventListener('click', () => {
    const backdrop = document.createElement('div');
    backdrop.className = 'menu-backdrop';
    backdrop.innerHTML = `<div class="menu" role="menu">${items
      .map(
        (item, i) =>
          `${item.danger ? '<hr>' : ''}<button role="menuitem" data-i="${i}" class="${item.danger ? 'danger-text' : ''}">${escapeHtml(item.label)}</button>`,
      )
      .join('')}</div>`;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const close = () => {
      backdrop.remove();
      removeEventListener('keydown', onKey);
      removeEventListener('hashchange', close);
    };
    addEventListener('keydown', onKey);
    addEventListener('hashchange', close);
    backdrop.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      close();
      if (target) void items[Number(target.dataset.i)].run();
    });
    document.body.append(backdrop);
    backdrop.querySelector<HTMLElement>('[role=menuitem]')?.focus();
  });
}

/**
 * Where toasts go while an AR session runs. WebXR's DOM overlay shows only the overlay's own
 * elements over the camera, so a toast added to the page's body would never be seen.
 */
let toastHost: HTMLElement | null = null;

/** Sends toasts into `host` (an AR session's overlay) until called again with null. */
export function setToastHost(host: HTMLElement | null) {
  toastHost = host;
}

/** Adds a toast where it shows: in the AR overlay while a session runs, on the page otherwise. */
function showToast(el: HTMLElement) {
  if (toastHost?.isConnected) {
    el.classList.add('in-ar');
    toastHost.append(el);
  } else document.body.append(el);
}

export function toast(text: string, isError = false) {
  const el = document.createElement('div');
  el.className = isError ? 'toast error' : 'toast';
  el.setAttribute('role', 'status');
  el.textContent = text;
  showToast(el);
  setTimeout(() => el.remove(), isError ? 4000 : 2000);
}

/** Asks for one line of text in a sheet (used for renaming). Resolves to null if cancelled. */
export function askText(title: string, label: string, value: string): Promise<string | null> {
  return new Promise((resolve) => {
    const { sheet, close } = openSheet(
      `<form class="sheet-form">
        <h2>${escapeHtml(title)}</h2>
        <label class="field">${escapeHtml(label)}<input name="value" required maxlength="60" value="${escapeHtml(value)}"></label>
        <div class="actions"><button class="primary">${t('measures.done')}</button><button type="button" class="ghost" data-act="cancel">${t('common.cancel')}</button></div>
      </form>`,
      title,
      () => resolve(null), // a no-op once the form has resolved
    );
    sheet.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      resolve(String(new FormData(e.target as HTMLFormElement).get('value')).trim());
      close();
    });
  });
}

/*
 * Loading feedback. Whenever the app waits for something (Google, Drive, the engine, the
 * database, the camera, a model), the user sees a spinner and a line saying what it is doing.
 * Screen readers hear it too (`role="status"`, `aria-busy`). The spinner stops turning when the
 * system asks for reduced motion, but stays visible.
 */

/** A small turning circle in the current text colour. Decorative: pair it with text. */
export const spinner = () => '<span class="spinner" aria-hidden="true"></span>';

/** A line with a spinner and what is happening, e.g. "Connecting to the engine…". */
export function loadingLine(text: string, className = ''): string {
  return `<p class="loading-line small${className ? ` ${className}` : ''}" role="status">${spinner()}<span>${escapeHtml(text)}</span></p>`;
}

/**
 * Runs `work` while `button` is disabled, marked busy and shows a spinner with `text`; then puts
 * the button back as it was. Returns (or throws) what `work` does.
 */
export async function withBusy<T>(button: HTMLButtonElement, text: string, work: () => Promise<T>): Promise<T> {
  const content = button.innerHTML;
  const disabled = button.disabled;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.classList.add('busy');
  button.innerHTML = `${spinner()}<span>${escapeHtml(text)}</span>`;
  try {
    return await work();
  } finally {
    button.innerHTML = content;
    button.disabled = disabled;
    button.removeAttribute('aria-busy');
    button.classList.remove('busy');
  }
}

/**
 * A toast with a spinner that stays while `work` runs, for actions started from a menu (no
 * button of their own). Returns (or throws) what `work` does.
 */
export async function withBusyToast<T>(text: string, work: () => Promise<T>): Promise<T> {
  const el = document.createElement('div');
  el.className = 'toast busy-toast';
  el.setAttribute('role', 'status');
  el.innerHTML = `${spinner()}<span>${escapeHtml(text)}</span>`;
  showToast(el);
  try {
    return await work();
  } finally {
    el.remove();
  }
}

/** Wait this long before showing the screen loader, so quick screens do not flicker. */
export const SCREEN_LOADING_DELAY_MS = 250;

/**
 * Covers `app` with a spinner and "Loading…" if the next screen takes a while to draw. Call it
 * before a screen starts loading; call the returned function when it is done. The loader also
 * goes away as soon as the screen draws anything into `app`, even if it keeps loading parts of
 * itself (those show their own loading lines).
 */
export function screenLoading(app: HTMLElement): () => void {
  let loader: HTMLElement | null = null;
  const done = () => {
    clearTimeout(timer);
    observer.disconnect();
    loader?.remove();
    loader = null;
  };
  const observer = new MutationObserver(done);
  observer.observe(app, { childList: true });
  const timer = setTimeout(() => {
    loader = document.createElement('div');
    loader.className = 'screen-loading';
    loader.innerHTML = loadingLine(t('common.loading'));
    loader.setAttribute('aria-busy', 'true');
    document.body.append(loader);
  }, SCREEN_LOADING_DELAY_MS);
  return done;
}

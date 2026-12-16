/**
 * The engine's own page, at http://127.0.0.1:<port>/. It lets the user connect the engine to
 * Google and follow its jobs without the web app: the page comes from the engine itself, so the
 * browser does not need to let a public website reach this computer (Chrome's "Apps on device"
 * permission, which a company policy may block). Pure: HTML and script as strings.
 *
 * Each page is in one language (the engine's). Dynamic values are written with `textContent`
 * by the script, never as HTML. No inline script: the texts travel as JSON in a non-executable
 * `<script type="application/json">` block, which the Content Security Policy allows.
 */

import type { EngineLang } from './messages';

export interface PageTexts {
  title: string;
  intro: string;
  engine: string;
  version: string;
  tools: string;
  toolsOk: string;
  toolsMissing: string;
  gpu: string;
  cpu: string;
  google: string;
  googleWhy: string;
  googleConnected: string;
  googleNotConnected: string;
  googleNotConfigured: string;
  googleRevoked: string;
  connect: string;
  disconnect: string;
  connecting: string;
  failed: string;
  jobs: string;
  noJobs: string;
  status: Record<'queued' | 'running' | 'done' | 'failed' | 'cancelled', string>;
  folders: string;
  openApp: string;
  callbackOk: string;
  callbackFailed: string;
}

export const PAGE_TEXTS: Record<EngineLang, PageTexts> = {
  es: {
    title: 'Motor de Room Scanner',
    intro:
      'Esta página la sirve el motor desde este PC. Aquí puedes conectarlo a Google Drive y ver sus trabajos, aunque el navegador no deje que la app web hable con el motor.',
    engine: 'Motor',
    version: 'Versión',
    tools: 'Herramientas',
    toolsOk: 'COLMAP y OpenMVS instalados',
    toolsMissing: 'Faltan COLMAP u OpenMVS: vuelve a ejecutar el instalador.',
    gpu: 'GPU',
    cpu: 'Sin GPU NVIDIA: usa el procesador',
    google: 'Google Drive del motor',
    googleWhy:
      'El motor tiene su propia conexión con Google, aparte de la de la app: revisa tu Drive cada 2 minutos, procesa las capturas nuevas y sube el modelo, aunque la app esté cerrada. Solo ve los archivos de Room Scanner.',
    googleConnected: 'Conectado',
    googleNotConnected: 'Sin conectar',
    googleNotConfigured: 'No disponible en esta versión del motor.',
    googleRevoked: 'Google retiró el acceso del motor (o venció). Vuelve a conectarlo.',
    connect: 'Conectar el motor a Google',
    disconnect: 'Desconectar',
    connecting: 'Termina de conectar en la página de Google…',
    failed: 'No se pudo. Revisa la ventana del motor.',
    jobs: 'Trabajos',
    noJobs: 'Todavía no hay trabajos.',
    status: {
      queued: 'En cola',
      running: 'Procesando',
      done: 'Listo',
      failed: 'Falló',
      cancelled: 'Cancelado',
    },
    folders: 'Sin Drive: copia el .zip en Documentos\\Room Scanner\\{inbox} y el modelo aparece en {models}.',
    openApp: 'Abrir la app',
    callbackOk: 'Listo: el motor de Room Scanner quedó conectado a Google Drive. Ya puedes cerrar esta pestaña.',
    callbackFailed: 'No se pudo conectar el motor a Google. Vuelve a intentarlo.',
  },
  en: {
    title: 'Room Scanner engine',
    intro:
      'This page is served by the engine on this PC. Here you can connect it to Google Drive and follow its jobs, even if the browser does not let the web app talk to the engine.',
    engine: 'Engine',
    version: 'Version',
    tools: 'Tools',
    toolsOk: 'COLMAP and OpenMVS installed',
    toolsMissing: 'COLMAP or OpenMVS is missing: run the setup again.',
    gpu: 'GPU',
    cpu: 'No NVIDIA GPU: uses the processor',
    google: 'The engine’s Google Drive',
    googleWhy:
      'The engine has its own Google connection, separate from the app’s: it checks your Drive every 2 minutes, processes new captures and uploads the model, even with the app closed. It only sees Room Scanner’s files.',
    googleConnected: 'Connected',
    googleNotConnected: 'Not connected',
    googleNotConfigured: 'Not available in this version of the engine.',
    googleRevoked: 'Google withdrew the engine’s access (or it expired). Connect it again.',
    connect: 'Connect the engine to Google',
    disconnect: 'Disconnect',
    connecting: 'Finish connecting on Google’s page…',
    failed: 'That did not work. Check the engine window.',
    jobs: 'Jobs',
    noJobs: 'No jobs yet.',
    status: {
      queued: 'Queued',
      running: 'Processing',
      done: 'Done',
      failed: 'Failed',
      cancelled: 'Cancelled',
    },
    folders: 'Without Drive: copy the .zip into Documents\\Room Scanner\\{inbox} and the model appears in {models}.',
    openApp: 'Open the app',
    callbackOk: 'Done: the Room Scanner engine is connected to Google Drive. You can close this tab.',
    callbackFailed: 'The engine could not connect to Google. Try again.',
  },
};

/** Headers for the engine's pages: nothing from elsewhere, no framing, no inline script. */
export const PAGE_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** JSON that cannot close the `<script>` block it sits in. */
const safeJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

export function pageHtml(lang: EngineLang): string {
  const t = PAGE_TEXTS[lang];
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.title)}</title>
<link rel="stylesheet" href="/page.css">
</head>
<body>
<h1>${esc(t.title)}</h1>
<p class="muted">${esc(t.intro)}</p>
<section>
<h2>${esc(t.engine)}</h2>
<p><span id="version"></span></p>
<p id="device" class="muted"></p>
<p id="tools"></p>
</section>
<section>
<h2>${esc(t.google)}</h2>
<p><strong id="google-state"></strong> <span id="google-email" class="muted"></span></p>
<p class="muted">${esc(t.googleWhy)}</p>
<p id="google-problem" class="warning" hidden></p>
<p><button id="connect" class="primary" hidden>${esc(t.connect)}</button> <button id="disconnect" hidden>${esc(t.disconnect)}</button></p>
<p id="google-wait" class="muted" hidden>${esc(t.connecting)}</p>
</section>
<section>
<h2>${esc(t.jobs)}</h2>
<ul id="jobs"></ul>
<p id="folders" class="muted"></p>
</section>
<p><a href="https://room-scanner.pages.dev/" rel="noopener">${esc(t.openApp)}</a></p>
<script type="application/json" id="texts">${safeJson(t)}</script>
<script src="/page.js"></script>
</body>
</html>`;
}

/** The page Google's sign-in lands on, in the user's tab, in the engine's language. */
export function callbackHtml(lang: EngineLang, ok: boolean): string {
  const t = PAGE_TEXTS[lang];
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.title)}</title>
<link rel="stylesheet" href="/page.css">
</head>
<body>
<h1>${esc(t.title)}</h1>
<p class="${ok ? '' : 'warning'}">${esc(ok ? t.callbackOk : t.callbackFailed)}</p>
<p><a href="/">${esc(t.title)}</a></p>
</body>
</html>`;
}

export const PAGE_CSS = `body{font-family:system-ui,sans-serif;background:#0f1115;color:#e8eaed;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.5}
h1{font-size:1.4rem}h2{font-size:1.05rem;margin-top:2rem}a{color:#4da3ff}
section{border-top:1px solid #2a2f37}.muted{color:#9aa0a6}.warning{color:#f6b04d}.ok{color:#5fd38d}
button{font:inherit;padding:.5rem 1rem;border-radius:8px;border:1px solid #3a404a;background:#1a1e25;color:#e8eaed;cursor:pointer}
button.primary{background:#4da3ff;border-color:#4da3ff;color:#0f1115;font-weight:600}
ul{padding-left:1.2rem}li{margin:.3rem 0}`;

/**
 * The page's script: reads the engine's state every few seconds and connects or disconnects
 * Google. Same-origin requests, so no browser permission is involved.
 */
export const PAGE_SCRIPT = `'use strict';
const t = JSON.parse(document.getElementById('texts').textContent);
const $ = (id) => document.getElementById(id);
const fail = () => { const p = $('google-problem'); p.textContent = t.failed; p.hidden = false; };
const api = (path, init) => fetch('/api/v1' + path, init).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r; });

function render(h, jobs) {
  $('version').textContent = t.version + ' ' + h.version;
  $('device').textContent = h.gpu ? t.gpu + ': ' + h.gpu : t.cpu;
  const tools = h.tools.colmap && h.tools.openmvs;
  $('tools').textContent = tools ? t.toolsOk : t.toolsMissing;
  $('tools').className = tools ? 'ok' : 'warning';
  const g = h.google;
  $('google-state').textContent = !g.configured ? t.googleNotConfigured : g.connected ? t.googleConnected : t.googleNotConnected;
  $('google-state').className = g.connected ? 'ok' : '';
  $('google-email').textContent = g.connected && g.email ? '(' + g.email + ')' : '';
  if (g.problem === 'revoked') { $('google-problem').textContent = t.googleRevoked; $('google-problem').hidden = false; }
  $('connect').hidden = !g.configured || g.connected;
  $('disconnect').hidden = !g.connected;
  if (g.connected) $('google-wait').hidden = true;
  $('folders').textContent = t.folders.replace('{inbox}', h.folders.inbox).replace('{models}', h.folders.models);
  const list = $('jobs');
  list.replaceChildren();
  if (!jobs.length) { const li = document.createElement('li'); li.className = 'muted'; li.textContent = t.noJobs; list.append(li); }
  for (const job of jobs.slice(-20).reverse()) {
    const li = document.createElement('li');
    const pct = job.status === 'running' ? ' ' + Math.round(job.progress * 100) + ' %' : '';
    li.textContent = (job.roomName || job.archive || job.id) + ' · ' + (t.status[job.status] || job.status) + pct;
    list.append(li);
  }
}

async function refresh() {
  try {
    const [h, jobs] = await Promise.all([api('/health').then((r) => r.json()), api('/jobs').then((r) => r.json())]);
    render(h, jobs);
  } catch {
    // The engine was closed: the page stays as it was.
  }
}

$('connect').addEventListener('click', async () => {
  try {
    const { url } = await (await api('/google/start', { method: 'POST' })).json();
    $('google-wait').hidden = false;
    // A new tab, so this page keeps showing the status (window.open with 'noopener' returns
    // null, so cut the opener link by hand); in this tab if tabs are blocked.
    const tab = window.open(url, '_blank');
    if (tab) tab.opener = null;
    else location.assign(url);
  } catch {
    fail();
  }
});
$('disconnect').addEventListener('click', async () => {
  try { await api('/google', { method: 'DELETE' }); } catch { fail(); }
  refresh();
});
refresh();
setInterval(refresh, 4000);
`;

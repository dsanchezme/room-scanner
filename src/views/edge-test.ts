import type { ArPlace } from '../ar';
import { ArSession } from '../ar-session';
import { FloorLevel, type FloorLine } from '../floor-line';
import { segmentOnScreen, type Vec2 } from '../floor-plan';
import { $, escapeHtml } from '../html';
import type { Vec3 } from '../hull';
import { getLocale, t } from '../i18n';
import { findEdge, toGrey, type ImageEdge } from '../image-edges';
import {
  addEdge,
  edgeNext,
  emptyRoom,
  placeEdge,
  roomOutline,
  spanOf,
  type EdgeOutline,
  type EdgeRoom,
  type MarkedWall,
  type PlacedEdge,
} from '../room-edges';
import { href } from '../router';
import { rememberedSkirting, rememberSkirting, skirtingMeters } from './common';
import { frame, loadingLine, toast, topBar, withBusy } from '../ui';

/**
 * A test of the room's edges found live with AR, with no model and no photos kept: the edge nearest
 * the reticle (or a tapped point) is looked for in the camera picture several times a second
 * (`image-edges.ts`) and shown over it, colored by what it is in the room (`room-edges.ts`): where
 * a wall meets the floor, the ceiling or another wall. Marking edges gives the walls; the corners
 * are where they meet, so those hidden by furniture are computed, and an upright edge aimed at
 * confirms a corner. The step line says what to aim at next and how many marks are still needed.
 * A skirting board of the floor's own tile shows its top far more than its foot: with its height
 * (taped, remembered on the phone), edges along the floor are taken as that top.
 * Nothing is sent; the last test's result is kept on this phone only (`localStorage`), shown
 * under the start even where AR is not offered, until the user clears it or runs another. Thin.
 */

/** Where the last test is kept on this phone. */
const LAST_KEY = 'roomScanner.lastEdgeTest';
/** How often the camera picture is searched (ms). */
const SEARCH_MS = 250;
/** The size the camera picture is searched at: enough for an edge, small enough to be quick. */
const SEARCH_SIZE = { width: 240, height: 480 };
/** The steps shown before the test starts. */
const PREP_STEPS = ['edgeTest.prep.1', 'edgeTest.prep.2', 'edgeTest.prep.3', 'edgeTest.prep.4'] as const;
const COLORS: Record<PlacedEdge['kind'], string> = {
  floor: '#48bb78',
  ceiling: '#63b3ed',
  ceilingHeight: '#63b3ed',
  upright: '#ffb020',
  none: 'rgba(255,255,255,0.6)',
};

/** The edge last found under the reticle, with where the camera was. */
interface LiveEdge {
  edge: ImageEdge;
  place: ArPlace;
  placed: PlacedEdge;
}

export async function showEdgeTest(app: HTMLElement) {
  app.innerHTML = frame(
    'settings',
    `${topBar({ back: { href: href({ name: 'settings' }), label: t('settings.title') } })}
    <header class="page-head"><h1>${t('edgeTest.title')}</h1></header>
    <main class="content">
      <p class="muted">${t('edgeTest.intro')}</p>
      <div class="card" data-role="support">${loadingLine(t('arTest.checking'), 'muted')}</div>
      <div data-role="result"></div>
      <div data-role="saved"></div>
      <div id="edge-overlay" class="ar-overlay" hidden>
        <canvas class="edge-live" aria-hidden="true"></canvas>
        <canvas class="edge-map" aria-hidden="true"></canvas>
        <div class="ar-reticle" aria-hidden="true"></div>
        <p class="ar-step" data-role="step" aria-live="polite"></p>
        <p data-role="live"></p>
        <p class="small" data-role="need"></p>
        <p class="small" data-role="last"></p>
        <div class="actions-row">
          <button class="primary" data-act="mark">${t('edgeTest.mark')}</button>
          <button class="secondary" data-act="undo" disabled>${t('edgeTest.undo')}</button>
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
  support.innerHTML = `<p>${t('edgeTest.prep')}</p>
    <ol class="ar-prep">${PREP_STEPS.map((key) => `<li>${t(key)}</li>`).join('')}</ol>
    <label class="field">${t('edgeTest.skirting')}
      <input type="number" inputmode="decimal" min="0" max="40" step="0.5" data-role="skirting" value="${escapeHtml(rememberedSkirting())}"></label>
    <button class="primary" data-act="start">${t('arTest.start')}</button>`;
  $(app, '[data-act=start]').addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    void withBusy(button, t('arTest.starting'), async () => {
      try {
        const typed = $<HTMLInputElement>(app, '[data-role=skirting]').value;
        rememberSkirting(typed);
        const skirtingM = skirtingMeters(typed);
        const { room, floorY } = await runTest(app, skirtingM);
        showResult($(app, '[data-role=result]'), room, floorY, skirtingM, null);
        keep(app, room, floorY, skirtingM);
      } catch (error) {
        console.error('Edge test failed', error);
        $(app, '#edge-overlay').hidden = true;
        toast(t('arTest.failed'), true);
      }
    });
  });
}

/** Runs one session until the user finishes it. */
async function runTest(app: HTMLElement, skirtingM: number | null): Promise<{ room: EdgeRoom; floorY: number | null }> {
  const overlay = $(app, '#edge-overlay');
  const stepLine = $(app, '[data-role=step]');
  const liveLine = $(app, '[data-role=live]');
  const needLine = $(app, '[data-role=need]');
  const last = $(app, '[data-role=last]');
  const markButton = $<HTMLButtonElement>(app, '[data-act=mark]');
  const undoButton = $<HTMLButtonElement>(app, '[data-act=undo]');
  const liveCanvas = $<HTMLCanvasElement>(app, '.edge-live');
  const mapCanvas = $<HTMLCanvasElement>(app, '.edge-map');
  overlay.hidden = false;
  const ar = await ArSession.start(overlay);
  ar.trackSurfaces();
  const level = new FloorLevel();
  let room = emptyRoom();
  const history: EdgeRoom[] = [];
  let live: LiveEdge | null = null;
  let searching = false;
  let searched = 0;

  const outline = () => roomOutline(room);
  const show = () => {
    const known = outline();
    stepLine.textContent = t(`edgeTest.next.${edgeNext(level.height() !== null, known)}`);
    needLine.textContent = needText(known);
    liveLine.textContent = live ? liveText(live.placed, skirtingM) : t('edgeTest.live.searching');
    markButton.disabled = !live || live.placed.kind === 'none';
    undoButton.disabled = !history.length;
  };

  /** What a mark did: kept under the step (a toast goes away), and as a toast. */
  const tell = (text: string, isError = false) => {
    last.textContent = text;
    last.classList.toggle('error-text', isError);
    toast(text, isError);
  };

  /** Looks for the edge near a point of the picture (shares; the reticle by default). */
  const search = async (at: [number, number] = [0.5, 0.5]): Promise<LiveEdge | null> => {
    const floorY = level.height();
    if (floorY === null) return null;
    const shot = await ar.grab(SEARCH_SIZE);
    const edge = findEdge(toGrey(shot.pixels, shot.width, shot.height), at);
    return edge ? { edge, place: shot.place, placed: placeEdge(shot.place, edge, floorY, room, skirtingM ?? 0) } : null;
  };

  const mark = (found: LiveEdge | null) => {
    if (!found) return tell(t('edgeTest.nothing'), true);
    const { placed, place } = found;
    if (placed.kind === 'none') return tell(liveText(placed, skirtingM), true);
    const before = room;
    const camera: [number, number] = [place.view[12], place.view[14]];
    const after = addEdge(room, placed, camera);
    if (after === before) return;
    history.push(before);
    room = after;
    if (placed.kind === 'upright') tell(t('edgeTest.marked.upright'));
    else if (placed.kind === 'ceilingHeight') tell(t('edgeTest.marked.height', { m: meters(placed.heightM) }));
    else if (room.walls.length > before.walls.length) tell(t('edgeTest.marked.wall', { n: room.walls.length }));
    else {
      const n = room.walls.findIndex((w, i) => w.ends.length !== before.walls[i].ends.length) + 1;
      tell(t('edgeTest.marked.same', { n }));
    }
    show();
  };

  ar.onFrame = () => {
    const place = ar.now?.place;
    if (place) level.add(ar.surfaceHits, place.view[13]);
    draw(liveCanvas, place ?? null, live, room, outline(), level.height());
    drawMap(mapCanvas, outline(), room, place ?? null);
    const now = performance.now();
    if (searching || now - searched < SEARCH_MS) return;
    searched = now;
    searching = true;
    void search()
      .then((found) => {
        live = found;
      })
      .catch((error: unknown) => console.error('The edge search failed', error))
      .finally(() => {
        searching = false;
        show();
      });
  };
  show();

  markButton.addEventListener('click', () => mark(live));
  undoButton.addEventListener('click', () => {
    const previous = history.pop();
    if (!previous) return;
    room = previous;
    tell(t('edgeTest.undone'));
    show();
  });
  // A tap on the camera picture looks for the edge there and marks it.
  overlay.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('button, .actions-row')) return;
    const at: [number, number] = [event.clientX / innerWidth, event.clientY / innerHeight];
    void search(at)
      .then((found) => {
        if (level.height() === null) return tell(t('edgeTest.next.floor'), true);
        if (found) live = found;
        mark(found);
      })
      .catch((error: unknown) => {
        console.error('The edge search failed', error);
        tell(t('edgeTest.nothing'), true);
      });
  });
  $(app, '[data-act=stop]').addEventListener('click', () => ar.end(), { once: true });
  await ar.ended;
  overlay.hidden = true;
  return { room, floorY: level.height() };
}

/** Centimeters with one decimal. */
const cm = (m: number) => (m * 100).toFixed(1);
/** Meters with two decimals. */
const meters = (m: number) => m.toFixed(2);

/** What the edge under the reticle is: along the floor, a skirting's top when its height was given. */
function liveText(placed: PlacedEdge, skirtingM: number | null): string {
  if (placed.kind === 'floor' && skirtingM !== null) return t('edgeTest.live.skirting', { cm: cm(skirtingM) });
  if (placed.kind === 'none') return t(`edgeTest.live.${placed.reason}`);
  if (placed.kind === 'ceilingHeight') return t('edgeTest.live.ceilingHeight', { m: meters(placed.heightM) });
  return t(`edgeTest.live.${placed.kind}`);
}

/** The marks still needed for the room, or what it has when nothing is missing. */
function needText(known: EdgeOutline): string {
  const walls = known.missingWalls;
  const height = known.heightM === null;
  if (walls > 0) {
    const key = walls === 1 ? 'wall' : 'walls';
    return t(`edgeTest.left.${key}${height ? 'Height' : ''}`, { n: walls });
  }
  const short = known.shortWalls;
  if (short.length === 1) return t('edgeTest.left.span', { walls: short[0].wall + 1, m: meters(short[0].neededM) });
  if (short.length) return t('edgeTest.left.spans', { walls: short.map((s) => s.wall + 1).join(', ') });
  if (!known.corners) return t('edgeTest.left.open');
  if (height) return t('edgeTest.left.height');
  const seen = known.corners.filter((c) => c.seen).length;
  return t('edgeTest.left.none', { corners: known.corners.length, seen, computed: known.corners.length - seen });
}

/** The edge under the reticle and the room found so far, drawn over the camera picture. */
function draw(
  canvas: HTMLCanvasElement,
  place: ArPlace | null,
  live: LiveEdge | null,
  room: EdgeRoom,
  known: EdgeOutline,
  floorY: number | null,
) {
  const ratio = devicePixelRatio || 1;
  const [w, h] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, w, h);
  const stroke = (
    a: { x: number; y: number },
    b: { x: number; y: number },
    color: string,
    width: number,
    dash: number[] = [],
  ) => {
    g.setLineDash(dash.map((d) => d * ratio));
    g.strokeStyle = color;
    g.lineWidth = width * ratio;
    g.beginPath();
    g.moveTo(a.x * w, a.y * h);
    g.lineTo(b.x * w, b.y * h);
    g.stroke();
  };
  if (place && floorY !== null) {
    const line = (a: Vec3, b: Vec3, color: string, width: number, dash: number[] = []) => {
      const seg = segmentOnScreen(place, a, b);
      if (seg) stroke(seg[0], seg[1], color, width, dash);
    };
    const top = known.heightM;
    if (known.corners) {
      // The room closed: its outline on the floor, its corners as posts (dashed where computed).
      const corners = known.corners;
      corners.forEach((c, i) => {
        const next = corners[(i + 1) % corners.length];
        const p: Vec3 = [c.at[0], floorY, c.at[1]];
        const q: Vec3 = [next.at[0], floorY, next.at[1]];
        line(p, q, '#48bb78', 3);
        line(p, [p[0], floorY + (top ?? 1), p[2]], '#ffb020', 3, c.seen ? [] : [8, 6]);
        if (top !== null) line([p[0], floorY + top, p[2]], [q[0], floorY + top, q[2]], '#63b3ed', 2);
      });
    } else {
      // The walls marked so far: the pieces aimed at, on the floor (orange when too short).
      room.walls.forEach((wall, i) => {
        const [a, b] = wallPiece(wall, known.lines[i]);
        const color = known.shortWalls.some((s) => s.wall === i) ? SHORT_COLOR : '#48bb78';
        line([a[0], floorY, a[1]], [b[0], floorY, b[1]], color, 3);
      });
    }
  }
  if (live)
    stroke(
      pointOf(live.edge.a),
      pointOf(live.edge.b),
      COLORS[live.placed.kind],
      5,
      live.placed.kind === 'none' ? [6, 6] : [],
    );
}

const pointOf = (p: readonly [number, number]) => ({ x: p[0], y: p[1] });

/** The room from above: the walls marked, the corners (hollow where computed) and the phone. */
function drawMap(canvas: HTMLCanvasElement, known: EdgeOutline, room: EdgeRoom, place: ArPlace | null) {
  const ratio = devicePixelRatio || 1;
  const [w, h] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, w, h);
  const points = [
    ...room.walls.flatMap((wall) => wall.ends),
    ...(known.corners ?? []).map((c) => c.at),
    ...(place ? [[place.view[12], place.view[14]] as [number, number]] : []),
  ];
  if (!points.length) return;
  const pad = 12 * ratio;
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const scale = Math.min((w - 2 * pad) / Math.max(x1 - x0, 2), (h - 2 * pad) / Math.max(z1 - z0, 2));
  const at = (p: readonly number[]): [number, number] => [
    w / 2 + (p[0] - (x0 + x1) / 2) * scale,
    h / 2 + (p[1] - (z0 + z1) / 2) * scale,
  ];
  g.lineWidth = 2 * ratio;
  if (known.corners) {
    g.strokeStyle = '#48bb78';
    g.beginPath();
    known.corners.forEach((c, i) => (i ? g.lineTo(...at(c.at)) : g.moveTo(...at(c.at))));
    g.closePath();
    g.stroke();
    for (const c of known.corners) {
      g.beginPath();
      g.arc(...at(c.at), 4 * ratio, 0, 2 * Math.PI);
      g.fillStyle = '#ffb020';
      g.strokeStyle = '#ffb020';
      if (c.seen) g.fill();
      else g.stroke();
    }
  } else {
    // Each wall marked so far, numbered as the marks name them (orange when too short).
    g.font = `${12 * ratio}px sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    room.walls.forEach((wall, i) => {
      const line = known.lines[i];
      const [a, b] = wallPiece(wall, line);
      const color = known.shortWalls.some((s) => s.wall === i) ? SHORT_COLOR : '#48bb78';
      g.strokeStyle = color;
      g.beginPath();
      g.moveTo(...at(a));
      g.lineTo(...at(b));
      g.stroke();
      const middle = at([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      // The number goes on the room's side of the wall.
      g.fillStyle = color;
      g.fillText(String(i + 1), middle[0] + line.normal[0] * 10 * ratio, middle[1] + line.normal[1] * 10 * ratio);
    });
  }
  if (place) {
    g.beginPath();
    g.arc(...at([place.view[12], place.view[14]]), 4 * ratio, 0, 2 * Math.PI);
    g.fillStyle = '#fff';
    g.fill();
  }
}

/** The color of a wall marked over too short a stretch. */
const SHORT_COLOR = '#ffb020';

/** A wall as drawn: its line over the stretch its pieces cover, half a meter more each way. */
function wallPiece(wall: MarkedWall, line: FloorLine): [Vec2, Vec2] {
  const [s0, s1] = spanOf(wall.ends, line);
  const along: Vec2 = [-line.normal[1], line.normal[0]];
  const at = (k: number): Vec2 => [line.at[0] + k * along[0], line.at[1] + k * along[1]];
  return [at(s0 - 0.5), at(s1 + 0.5)];
}

/** A test kept on this phone. */
interface Kept {
  savedAt: string;
  room: EdgeRoom;
  floorY: number | null;
  /** Missing on tests kept before the skirting's height was asked for. */
  skirtingM?: number | null;
}

/** Keeps the test on this phone, to see it again. */
function keep(app: HTMLElement, room: EdgeRoom, floorY: number | null, skirtingM: number | null) {
  try {
    localStorage.setItem(
      LAST_KEY,
      JSON.stringify({ savedAt: new Date().toISOString(), room, floorY, skirtingM } satisfies Kept),
    );
  } catch (error) {
    console.warn('The edge test could not be kept on this phone', error);
    toast(t('edgeTest.notSaved'), true);
    return;
  }
  // The one just run shows above: the older one it replaced goes.
  $(app, '[data-role=saved]').innerHTML = '';
}

/** The test kept on this phone, or null (none, or unreadable). */
function readKept(): Kept | null {
  try {
    const kept = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as Kept | null;
    return kept && Array.isArray(kept.room?.walls) ? kept : null;
  } catch {
    return null;
  }
}

/** The last test kept on this phone, under the start, with a button to clear it. */
function showSaved(app: HTMLElement) {
  const host = $(app, '[data-role=saved]');
  const kept = readKept();
  if (!kept) return;
  showResult(host, kept.room, kept.floorY, kept.skirtingM ?? null, new Date(kept.savedAt));
  host
    .querySelector('.card')
    ?.insertAdjacentHTML('beforeend', `<button class="ghost" data-act="forget">${t('edgeTest.forget')}</button>`);
  $(host, '[data-act=forget]').addEventListener('click', () => {
    localStorage.removeItem(LAST_KEY);
    host.innerHTML = '';
  });
}

/**
 * What the test found: the corners (seen or computed) and the sides between them, to copy. Just
 * run (`savedAt` null) or kept from an earlier one.
 */
function showResult(
  host: HTMLElement,
  room: EdgeRoom,
  floorY: number | null,
  skirtingM: number | null,
  savedAt: Date | null,
) {
  const known = roomOutline(room);
  const corners = known.corners;
  const sides = corners
    ? corners.map((c, i) => {
        const next = corners[(i + 1) % corners.length];
        return Math.hypot(next.at[0] - c.at[0], next.at[1] - c.at[1]);
      })
    : [];
  const report = JSON.stringify({
    floorY,
    skirtingM,
    walls: room.walls.map((wall) => ({ ...wall.line, ends: wall.ends, fromCeiling: wall.fromCeiling })),
    uprights: room.uprights,
    heights: room.heights,
    corners,
    sides,
    savedAt: savedAt?.toISOString() ?? null,
    userAgent: navigator.userAgent,
  });
  const body = corners
    ? `<p>${t('edgeTest.result.closed', { corners: corners.length })}</p>
       <ol>${sides
         .map(
           (m, i) =>
             `<li>${t('edgeTest.result.side', { m: meters(m) })} · ${t(
               corners[i].seen ? 'edgeTest.corner.seen' : 'edgeTest.corner.computed',
             )}</li>`,
         )
         .join('')}</ol>
       ${known.heightM !== null ? `<p>${t('edgeTest.result.height', { m: meters(known.heightM) })}</p>` : ''}
       ${skirtingM !== null ? `<p class="small">${t('edgeTest.result.skirting', { cm: cm(skirtingM) })}</p>` : ''}
       <p class="muted small">${t('edgeTest.result.estimated')}</p>`
    : `<p>${needText(known)}</p>`;
  host.innerHTML = `
    <section class="group">
      <h2 class="section-label">${
        savedAt ? t('edgeTest.saved', { date: savedAt.toLocaleString(getLocale()) }) : t('edgeTest.result.title')
      }</h2>
      <div class="card">
        ${body}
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

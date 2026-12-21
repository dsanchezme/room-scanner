import { cameraCenter, worldRay } from '../ar';
import type { ArSession } from '../ar-session';
import type { Vec3 } from '../hull';
import {
  aimOnFloor,
  aimOnWalls,
  cornerAction,
  flatDistance,
  floorHeight,
  openingAction,
  openingFrom,
  openingOutline,
  planGuide,
  segmentOnScreen,
  type FloorAim,
  type Opening,
  type OpeningKind,
  type PlanPhase,
  type WallAim,
} from '../floor-plan';
import { t, type MessageKey } from '../i18n';
import { $ } from '../html';
import { icons } from '../ui';
import type { SessionTrace } from '../room-trace';

/**
 * Tracing a room with AR tracking (`floor-plan.ts` holds every rule), over a running AR session:
 * an aim circle in the middle, the outline drawn over the floor as it grows, and one main button
 * whose action follows the step (add a corner, close, set the height, mark a door or window
 * corner). Used alone to draw a floor plan (`plan-draw.ts`) and at the start of a room's walk
 * (`ar-walk.ts`). It lays its own layer over the capture screen and takes the session's frames
 * until it ends; the caller keeps the session. Device code, kept thin.
 */

/** How often the floor is looked for while it is not known (ms). */
const FLOOR_SEARCH_MS = 250;

export interface TraceOptions {
  /** Outdoor spaces have no ceiling: the height step is left out. */
  outdoor: boolean;
  /** Whether it can be skipped before the first corner (the walk then goes on without it). */
  skippable: boolean;
  /** The finishing button's text, after the doors and windows. */
  doneLabel: MessageKey;
}

export type TraceOutcome =
  /** Traced through to the end. */
  | { action: 'done'; trace: SessionTrace }
  /** Skipped before the first corner. */
  | { action: 'skip' }
  /** Left (or the AR session ended): with what was traced, if the outline was closed. */
  | { action: 'exit'; trace: SessionTrace | null };

export function traceRoom(host: HTMLElement, ar: ArSession, options: TraceOptions): Promise<TraceOutcome> {
  const { outdoor } = options;
  const layer = document.createElement('div');
  layer.className = 'trace-layer plan-draw';
  layer.innerHTML = `
      <canvas class="overlay"></canvas>
      <div class="aim" aria-hidden="true"></div>
      <div class="aim-readout" aria-live="off"></div>
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip"><span class="phase-label">${t('plan.phase.floor')}</span></span>
        <button class="round" data-act="undo" aria-label="${t('plan.undo')}" disabled>${icons.back()}</button>
      </div>
      <div class="guide" role="status"><span class="msg">${t('plan.guide.floor')}</span></div>
      <div class="cap-bottom">
        <div class="segmented kind-toggle" role="radiogroup" aria-label="${t('plan.openingKind')}" hidden>
          <button role="radio" aria-checked="true" data-kind="door">${t('plan.door')}</button>
          <button role="radio" aria-checked="false" data-kind="window">${t('plan.window')}</button>
        </div>
        <div class="controls">
          <button class="cap-button" data-act="second" hidden></button>
          <button class="cap-button wide highlight" data-act="main" disabled>${t('plan.addCorner')}</button>
        </div>
      </div>
      <div class="flash"></div>`;
  host.append(layer);
  const canvas = $<HTMLCanvasElement>(layer, '.overlay');
  const aimEl = $(layer, '.aim');
  const readout = $(layer, '.aim-readout');
  const msg = $(layer, '.msg');
  const phaseLabel = $(layer, '.phase-label');
  const mainButton = $<HTMLButtonElement>(layer, '[data-act=main]');
  const secondButton = $<HTMLButtonElement>(layer, '[data-act=second]');
  const undoButton = $<HTMLButtonElement>(layer, '[data-act=undo]');
  const kindToggle = $(layer, '.kind-toggle');
  const flash = $(layer, '.flash');

  let running = true;
  let phase: PlanPhase = 'floor';
  let floorY = 0;
  const corners: Vec3[] = [];
  let heightM: number | null = null;
  const openings: Opening[] = [];
  let openingKind: OpeningKind = 'door';
  let openingStart: WallAim | null = null;
  // What the aim gives this frame, kept for the button taps.
  let floorAim: FloorAim | null = null;
  let wallAim: WallAim | null = null;
  let canTap = false;
  let closes = false;
  let shownMessage: MessageKey | null = null;

  const closed = () => phase === 'height' || phase === 'openings';
  const traced = (openingsMarked: boolean): SessionTrace => ({
    floorY,
    corners: corners.map((c): Vec3 => [c[0], c[1], c[2]]),
    heightM,
    openings: [...openings],
    openingsMarked,
  });

  let settle: (outcome: TraceOutcome) => void = () => undefined;
  const outcome = new Promise<TraceOutcome>((resolve) => (settle = resolve));
  const previousFrame = ar.onFrame;
  const finish = (result: TraceOutcome) => {
    if (!running) return;
    running = false;
    ar.onFrame = previousFrame;
    layer.remove();
    settle(result);
  };

  const pulse = () => {
    flash.classList.remove('on');
    void flash.offsetWidth; // restart the CSS animation
    flash.classList.add('on');
    navigator.vibrate?.(30);
  };

  const setPhase = (next: PlanPhase) => {
    phase = next;
    openingStart = null;
    kindToggle.hidden = next !== 'openings';
    updateButtons();
  };

  /** Before the first corner, a trace that may be skipped offers to. */
  const offersSkip = () => options.skippable && (phase === 'floor' || (phase === 'corners' && !corners.length));

  const updateButtons = () => {
    undoButton.disabled = phase === 'floor' || (phase === 'corners' && !corners.length);
    secondButton.hidden = phase === 'floor' && !offersSkip();
    if (offersSkip()) {
      secondButton.textContent = t('plan.skipTrace');
      secondButton.disabled = false;
    } else if (phase === 'corners') {
      secondButton.textContent = t('plan.close');
      secondButton.disabled = corners.length < 3;
    } else if (phase === 'height') {
      secondButton.textContent = t('plan.skip');
      secondButton.disabled = false;
    } else if (phase === 'openings') {
      secondButton.textContent = t(options.doneLabel);
      secondButton.disabled = !!openingStart;
    }
    if (phase === 'corners') mainButton.textContent = t(closes ? 'plan.close' : 'plan.addCorner');
    else if (phase === 'height') mainButton.textContent = t('plan.setHeight');
    else if (phase === 'openings') mainButton.textContent = t(openingStart ? 'plan.markEnd' : 'plan.markStart');
    phaseLabel.textContent =
      phase === 'corners'
        ? t('plan.corners', { count: corners.length })
        : phase === 'openings'
          ? t('plan.openings', { count: openings.length })
          : t(`plan.phase.${phase}`);
  };

  const closeOutline = () => {
    pulse();
    setPhase(outdoor ? 'openings' : 'height');
  };

  mainButton.addEventListener('click', () => {
    if (!canTap) return;
    if (phase === 'corners' && floorAim?.usable) {
      if (closes) return closeOutline();
      corners.push(floorAim.point);
      pulse();
    } else if (phase === 'height' && wallAim) {
      heightM = wallAim.heightM;
      pulse();
      setPhase('openings');
    } else if (phase === 'openings' && wallAim) {
      if (!openingStart) openingStart = wallAim;
      else {
        openings.push(openingFrom(openingStart, wallAim, openingKind));
        openingStart = null;
      }
      pulse();
    }
    updateButtons();
  });

  secondButton.addEventListener('click', () => {
    if (offersSkip()) finish({ action: 'skip' });
    else if (phase === 'corners' && corners.length >= 3) closeOutline();
    else if (phase === 'height') setPhase('openings');
    else if (phase === 'openings' && !openingStart) finish({ action: 'done', trace: traced(true) });
  });

  undoButton.addEventListener('click', () => {
    if (phase === 'corners') corners.pop();
    else if (phase === 'height') setPhase('corners');
    else if (phase === 'openings') {
      if (openingStart) openingStart = null;
      else if (openings.length) openings.pop();
      else {
        heightM = null;
        setPhase(outdoor ? 'corners' : 'height');
      }
    }
    updateButtons();
  });

  kindToggle.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-kind]');
    if (!button) return;
    openingKind = button.dataset.kind as OpeningKind;
    for (const b of kindToggle.querySelectorAll('[data-kind]')) {
      b.setAttribute('aria-checked', String(b === button));
    }
  });

  const leave = () => finish({ action: 'exit', trace: closed() ? traced(false) : null });
  $(layer, '[data-act=exit]').addEventListener('click', () => {
    // Before the outline is closed there is nothing to keep: ask before dropping the corners.
    if (!closed() && corners.length && !confirm(t('plan.confirmDiscard'))) return;
    leave();
  });
  void ar.ended.then(leave);

  ar.onFrame = () => {
    if (!running) return;
    const now = ar.now;
    const ray = now ? worldRay(now.place, 0.5, 0.5) : null;
    floorAim = ray && phase !== 'floor' ? aimOnFloor(ray, floorY) : null;
    wallAim = ray && closed() ? aimOnWalls(ray, corners, floorY) : null;
    const action = phase === 'corners' && floorAim?.usable ? cornerAction(corners, floorAim.point) : null;
    const guide = planGuide({
      phase,
      tracking: !!now,
      corners: corners.length,
      aim: floorAim,
      action,
      heightM: wallAim?.heightM ?? null,
      opening: wallAim ? openingAction(openingStart, wallAim, openingKind, openings.length) : null,
    });
    canTap = guide.canTap;
    if (closes !== guide.closes) {
      closes = guide.closes;
      updateButtons();
    }
    mainButton.disabled = !canTap;
    aimEl.classList.toggle('ready', canTap);
    if (guide.message !== shownMessage) {
      shownMessage = guide.message;
      msg.textContent = t(guide.message);
    }
    readout.textContent = readoutText();
    draw();
  };

  /** The live value under the aim: the wall being drawn, the height, or the door or window's size. */
  function readoutText(): string {
    const cm = (m: number) => Math.round(m * 100);
    if (phase === 'corners' && floorAim?.usable && corners.length) {
      return t('plan.readout', { cm: cm(flatDistance(corners.at(-1)!, floorAim.point)) });
    }
    if (phase === 'height' && wallAim) return t('plan.readout', { cm: cm(wallAim.heightM) });
    if (phase === 'openings' && wallAim && openingStart && wallAim.wall === openingStart.wall) {
      const o = openingFrom(openingStart, wallAim, openingKind);
      return t('plan.readoutSize', { width: cm(o.toM - o.fromM), height: cm(o.topM - o.bottomM) });
    }
    return '';
  }

  function draw() {
    const ratio = devicePixelRatio || 1;
    const [w, h] = [canvas.clientWidth * ratio, canvas.clientHeight * ratio];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    const g = canvas.getContext('2d')!;
    g.clearRect(0, 0, w, h);
    const place = ar.now?.place;
    if (!place || phase === 'floor') return;
    const line = (a: Vec3, b: Vec3, color: string, width: number, dash: number[] = []) => {
      const seg = segmentOnScreen(place, a, b);
      if (!seg) return;
      g.setLineDash(dash.map((d) => d * ratio));
      g.strokeStyle = color;
      g.lineWidth = width * ratio;
      g.beginPath();
      g.moveTo(seg[0].x * w, seg[0].y * h);
      g.lineTo(seg[1].x * w, seg[1].y * h);
      g.stroke();
    };
    const up = (p: Vec3, by: number): Vec3 => [p[0], p[1] + by, p[2]];
    const accent = '#ffb020';
    corners.forEach((c, i) => {
      const next = corners[i + 1] ?? (closed() ? corners[0] : null);
      if (next) line(c, next, accent, 4);
      if (heightM != null) {
        line(c, up(c, heightM), 'rgba(255,255,255,0.7)', 2);
        if (next) line(up(c, heightM), up(next, heightM), 'rgba(255,255,255,0.7)', 2);
      }
    });
    if (phase === 'corners' && floorAim?.usable && corners.length)
      line(corners.at(-1)!, floorAim.point, '#fff', 3, [8, 6]);
    const outline = (o: Opening, color: string) => {
      const q = openingOutline(corners, floorY, o);
      q.forEach((p, i) => line(p, q[(i + 1) % 4], color, 3));
    };
    for (const o of openings) outline(o, o.kind === 'door' ? '#9ae6b4' : '#63b3ed');
    if (phase === 'openings' && openingStart && wallAim?.wall === openingStart.wall) {
      outline(openingFrom(openingStart, wallAim, openingKind), '#fff');
    }
    g.setLineDash([]);
  }

  // Look for the floor until it is found: a surface well below the phone under the aim.
  setPhase('floor');
  void (async () => {
    while (running && phase === 'floor') {
      const now = ar.now;
      if (now) {
        const hit = await ar.hitTest(worldRay(now.place, 0.5, 0.5));
        const found = floorHeight(cameraCenter(now.place), hit);
        if (found != null && running && phase === 'floor') {
          floorY = found;
          pulse();
          setPhase('corners');
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, FLOOR_SEARCH_MS));
    }
  })();
  return outcome;
}

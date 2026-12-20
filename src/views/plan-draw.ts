import { saveRoom, type Room } from '../db';
import { cameraCenter, worldRay } from '../ar';
import { ArSession } from '../ar-session';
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
  toPlan,
  type FloorAim,
  type Opening,
  type OpeningKind,
  type PlanPhase,
  type WallAim,
} from '../floor-plan';
import { kindOf } from '../kinds';
import { t, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { icons, spinner } from '../ui';
import { showFailure } from './ar-capture';

/**
 * Drawing a room's floor plan with AR tracking (`floor-plan.ts` holds every rule). Full screen,
 * the camera behind the page: an aim circle in the middle, the outline drawn over the floor as
 * it grows, and one main button whose action follows the step (add a corner, close, set the
 * height, mark a door or window corner). The plan is saved once the outline is closed; leaving
 * earlier keeps the plan the space had. Device code, kept thin.
 */

/** How often the floor is looked for while it is not known (ms). */
const FLOOR_SEARCH_MS = 250;

export async function openPlanDraw(root: HTMLElement, room: Room, onExit: () => void) {
  const outdoor = kindOf(room) === 'outdoor';
  if (!(await showIntro(root, room, outdoor))) return onExit();

  root.innerHTML = `
    <div class="capture ar-capture plan-draw">
      <canvas class="overlay"></canvas>
      <div class="aim" aria-hidden="true"></div>
      <div class="aim-readout" aria-live="off"></div>
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip"><span class="phase-label">${t('plan.phase.floor')}</span></span>
        <button class="round" data-act="undo" aria-label="${t('plan.undo')}" disabled>${icons.back()}</button>
      </div>
      <div class="guide" role="status">${spinner()}<span class="msg">${t('arCapture.starting')}</span></div>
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
      <div class="flash"></div>
    </div>`;
  const captureEl = $(root, '.capture');
  const canvas = $<HTMLCanvasElement>(root, '.overlay');
  const aimEl = $(root, '.aim');
  const readout = $(root, '.aim-readout');
  const msg = $(root, '.msg');
  const working = $(root, '.guide .spinner');
  const phaseLabel = $(root, '.phase-label');
  const mainButton = $<HTMLButtonElement>(root, '[data-act=main]');
  const secondButton = $<HTMLButtonElement>(root, '[data-act=second]');
  const undoButton = $<HTMLButtonElement>(root, '[data-act=undo]');
  const kindToggle = $(root, '.kind-toggle');
  const flash = $(root, '.flash');

  let ar: ArSession;
  try {
    ar = await ArSession.start(captureEl);
  } catch (error) {
    console.error('Could not start the AR session', error);
    showFailure(root, (await ArSession.supported()) ? t('arCapture.failed') : t('arCapture.unsupported'), onExit);
    return;
  }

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

  const finish = async (save: boolean) => {
    if (!running) return;
    running = false;
    ar.end();
    if (save && closed()) {
      room.plan = toPlan(corners, heightM, openings);
      await saveRoom(room);
      location.hash = href({ name: 'plan', id: room.id });
      return;
    }
    onExit();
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
    phaseLabel.textContent = t(`plan.phase.${next}`);
    kindToggle.hidden = next !== 'openings';
    secondButton.hidden = next === 'floor';
    updateButtons();
  };

  const updateButtons = () => {
    undoButton.disabled = phase === 'floor' || (phase === 'corners' && !corners.length);
    if (phase === 'corners') {
      secondButton.textContent = t('plan.close');
      secondButton.disabled = corners.length < 3;
      mainButton.textContent = t(closes ? 'plan.close' : 'plan.addCorner');
    } else if (phase === 'height') {
      secondButton.textContent = t('plan.skip');
      secondButton.disabled = false;
      mainButton.textContent = t('plan.setHeight');
    } else if (phase === 'openings') {
      secondButton.textContent = t('plan.done');
      secondButton.disabled = !!openingStart;
      mainButton.textContent = t(openingStart ? 'plan.markEnd' : 'plan.markStart');
    }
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
    if (phase === 'corners' && corners.length >= 3) closeOutline();
    else if (phase === 'height') setPhase('openings');
    else if (phase === 'openings' && !openingStart) void finish(true);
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

  $(root, '[data-act=exit]').addEventListener('click', () => {
    // Before the outline is closed there is nothing to save: ask before dropping the corners.
    if (!closed() && corners.length && !confirm(t('plan.confirmDiscard'))) return;
    void finish(true);
  });
  void ar.ended.then(() => void finish(true));

  ar.onFrame = () => {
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
  working.classList.add('hidden');
  setPhase('floor');
  while (running && phase === 'floor') {
    const now = ar.now;
    if (now) {
      const hit = await ar.hitTest(worldRay(now.place, 0.5, 0.5));
      const found = floorHeight(cameraCenter(now.place), hit);
      if (found != null && running) {
        floorY = found;
        pulse();
        setPhase('corners');
        break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, FLOOR_SEARCH_MS));
  }
}

/** The screen before the camera: the steps, and a button whose tap opens the AR session. */
function showIntro(root: HTMLElement, room: Room, outdoor: boolean): Promise<boolean> {
  const steps = (outdoor ? [1, 2, 4] : [1, 2, 3, 4]).map((n, i) => [i + 1, n] as const);
  root.innerHTML = `<div class="coach">
      <div class="topbar"><button class="icon-button" data-act="close" aria-label="${t('common.close')}">${icons.close()}</button><span class="muted">${escapeHtml(room.name)}</span></div>
      <main class="content">
        <h1>${t('plan.intro.title')}</h1>
        <ol class="coach-steps">${steps
          .map(
            ([shown, n]) =>
              `<li><span class="step-marker">${shown}</span><span><strong>${t(`plan.intro.${n}` as MessageKey)}</strong><span class="muted">${t(`plan.intro.${n}.hint` as MessageKey)}</span></span></li>`,
          )
          .join('')}</ol>
      </main>
      <div class="bottom-action">
        <p class="muted center small">${t('plan.intro.tips')}</p>
        <button class="primary" data-act="start">${t('plan.intro.start')}</button>
      </div>
    </div>`;
  return new Promise((resolve) => {
    $(root, '[data-act=start]').addEventListener('click', () => resolve(true));
    $(root, '[data-act=close]').addEventListener('click', () => resolve(false));
  });
}

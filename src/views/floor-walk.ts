import { addShot, getProject, listRooms, newRoom, saveRoom, uid, type Room } from '../db';
import { cameraCenter, turnRate, type ArPlace } from '../ar';
import { HitCollector } from '../surface';
import { ArSession, type ArNow } from '../ar-session';
import { analyzePixels, THUMB_H, THUMB_W } from '../quality';
import { decideWalk, lookOf, plainStreak, WalkCoverage } from '../walk';
import { clock, freeName, mapView, ROOM_NAMES, WalkTally } from '../floor-walk';
import { t } from '../i18n';
import { escapeHtml, $ } from '../html';
import { icons, spinner, toast } from '../ui';
import { showFailure, toJpeg } from './ar-capture';
import { projectName } from './common';

/**
 * A whole floor walked in one go, room after room, without closing the camera (`floor-walk.ts`).
 * Before starting the user says which room they are in; "Room" names the next one when they walk
 * into it. Photos are taken by themselves as in one room's walk (`decideWalk`) and each goes to
 * the room in progress, which becomes a space of the floor (walked with AR, like the spaces the
 * single-room walk makes), so each is processed on its own afterwards. A room is saved with its
 * first photo; leaving keeps every room walked. On screen: the room and how much of it the
 * photos have seen, the walk's time, meters and photos, a small map of the route with where the
 * phone looks, and Pause. Device code, kept thin.
 */

const DECISION_MS = 150;
/** Colors of the rooms on the small map, in turn. */
const ROOM_COLORS = ['#4fd1c5', '#f6ad55', '#9f7aea', '#68d391', '#fc8181', '#63b3ed', '#f6e05e', '#ed64a6'];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A room of the walk: its space once it has a photo, its photos' coverage and count. */
interface WalkedRoom {
  name: string;
  space: Room | null;
  coverage: WalkCoverage;
  photos: number;
  textures: number[];
}

export async function openFloorWalk(root: HTMLElement, projectId: string, floor: string, onExit: () => void) {
  const project = await getProject(projectId);
  if (!project) return onExit();
  const taken = (await listRooms(projectId)).filter((r) => r.floor.trim() === floor.trim()).map((r) => r.name);
  const first = await pickName(root, t('floorWalk.title', { floor }), projectName(project), taken);
  if (first === null) return onExit();

  root.innerHTML = `
    <div class="capture ar-capture floor-walk">
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip floor-walk-room"><span class="grow"><strong data-role="room"></strong><span class="small" data-role="seen"></span></span></span>
        <button class="cap-button" data-act="finish">${t('floorWalk.done')}</button>
      </div>
      <p class="floor-walk-stats" data-role="stats" aria-live="off"></p>
      <canvas class="walk-map floor-walk-map" role="img" aria-label="${t('floorWalk.map')}"></canvas>
      <div class="guide" role="status">${spinner()}<span class="msg">${t('arCapture.starting')}</span></div>
      <div class="floor-walk-names" data-role="names" hidden></div>
      <div class="cap-bottom">
        <div class="controls">
          <button class="cap-button" data-act="pause">${t('floorWalk.pause')}</button>
          <button class="cap-button" data-act="room">${t('floorWalk.nextRoom')}</button>
        </div>
      </div>
      <div class="flash"></div>
    </div>`;
  const captureEl = $(root, '.capture');
  const msg = $(root, '.msg');
  const working = $(root, '.guide .spinner');
  const roomLabel = $(root, '[data-role=room]');
  const seenLabel = $(root, '[data-role=seen]');
  const stats = $(root, '[data-role=stats]');
  const map = $<HTMLCanvasElement>(root, '.floor-walk-map');
  const names = $(root, '[data-role=names]');
  const pauseButton = $<HTMLButtonElement>(root, '[data-act=pause]');
  const roomButton = $<HTMLButtonElement>(root, '[data-act=room]');
  const flash = $(root, '.flash');

  let ar: ArSession;
  try {
    ar = await ArSession.start(captureEl);
  } catch (error) {
    console.error('Could not start the AR session', error);
    showFailure(root, (await ArSession.supported()) ? t('arCapture.failed') : t('arCapture.unsupported'), onExit);
    return;
  }
  working.classList.add('hidden');
  ar.trackSurfaces();

  const rooms: WalkedRoom[] = [];
  const startRoom = (name: string) => {
    rooms.push({ name, space: null, coverage: new WalkCoverage(), photos: 0, textures: [] });
    taken.push(name);
  };
  startRoom(first);
  const current = () => rooms[rooms.length - 1];

  let running = true;
  let paused = false;
  /** Choosing the next room's name: no photos meanwhile. */
  let naming = false;
  let busy = false;
  let photos = 0;
  let last: ArPlace | null = null;
  let lastShotAt = -Infinity;
  let previous: ArNow | null = null;
  const tally = new WalkTally();
  const between = new HitCollector();

  const update = () => {
    const room = current();
    roomLabel.textContent = room.name;
    seenLabel.textContent = t('floorWalk.seen', { percent: Math.round(room.coverage.progress() * 100) });
    stats.textContent = t(paused ? 'floorWalk.statsPaused' : 'floorWalk.stats', {
      time: clock(tally.seconds),
      meters: Math.round(tally.meters),
      photos,
    });
    pauseButton.textContent = t(paused ? 'floorWalk.resume' : 'floorWalk.pause');
    pauseButton.classList.toggle('highlight', paused);
  };

  const exit = async () => {
    if (!running) return;
    running = false;
    ar.end();
    const saved = rooms.filter((r) => r.space);
    if (saved.length) toast(t('floorWalk.saved', { count: saved.length }));
    onExit();
  };
  $(root, '[data-act=exit]').addEventListener('click', () => void exit());
  $(root, '[data-act=finish]').addEventListener('click', () => void exit());
  void ar.ended.then(() => void exit());
  pauseButton.addEventListener('click', () => {
    paused = !paused;
    msg.textContent = t(paused ? 'floorWalk.pausedHint' : 'walk.keepWalking');
    update();
  });
  roomButton.addEventListener('click', () => {
    if (naming) return;
    naming = true;
    names.hidden = false;
    msg.textContent = t('floorWalk.whichRoom');
    void pickNameInline(names, taken).then((name) => {
      naming = false;
      names.hidden = true;
      if (name) {
        startRoom(name);
        // The new room's photos start from where the phone is now.
        last = null;
        toast(t('floorWalk.roomStarted', { name }));
      }
      update();
    });
  });

  /** The room in progress as a space of the floor, made with its first photo. */
  async function spaceOf(room: WalkedRoom): Promise<Room> {
    if (room.space) return room.space;
    const space = newRoom(projectId, room.name, floor, 'room', Date.now(), 'ar');
    await saveRoom(space);
    room.space = space;
    return space;
  }

  async function shoot() {
    if (busy) return;
    busy = true;
    try {
      const room = current();
      const frame = await ar.grab();
      const space = await spaceOf(room);
      const blob = await toJpeg(frame);
      const pixels = analyzePixels(frame.pixels, frame.width, frame.height);
      const look = lookOf(frame.place);
      await addShot({
        id: uid(),
        roomId: space.id,
        blob,
        width: frame.width,
        height: frame.height,
        takenAt: Date.now(),
        headingDeg: look.headingDeg,
        pitchDeg: look.pitchDeg,
        spot: 0,
        sharpness: pixels.sharpness,
        stepsSinceLast: 0,
        auto: true,
        ar: frame.place,
        surface: [...frame.surface, ...between.take()],
        source: 'ar',
      });
      last = frame.place;
      lastShotAt = performance.now();
      room.textures.push(pixels.texture);
      room.coverage.add(frame.place);
      room.photos++;
      photos++;
      flash.classList.remove('on');
      void flash.offsetWidth; // restart the CSS animation
      flash.classList.add('on');
      navigator.vibrate?.(30);
    } catch (error) {
      console.error('Could not save the photo', error);
    } finally {
      busy = false;
    }
  }

  async function decide() {
    const thumb = ar.now ? await ar.grab({ width: THUMB_W, height: THUMB_H }) : null;
    const place = thumb?.place ?? null;
    if (place) tally.add(place, performance.now(), rooms.length - 1, paused || naming);
    drawMap(map, tally, place);
    update();
    if (!running || paused || naming) return;
    if (thumb && place) between.add(thumb.surface, cameraCenter(place));
    const rate = place && previous ? turnRate(previous.place, place, (performance.now() - previous.time) / 1000) : 0;
    previous = place ? { place, time: performance.now() } : null;
    const room = current();
    const decision = decideWalk({
      now: place,
      last,
      frame: thumb ? analyzePixels(thumb.pixels, thumb.width, thumb.height) : { sharpness: 0, texture: 0, clipped: 0 },
      rotationRateDps: rate,
      msSinceLastShot: performance.now() - lastShotAt,
      plainInARow: plainStreak(room.textures),
      missing: room.coverage.missing(),
    });
    // A room fully seen: the next step is the next room, not more of this one.
    msg.textContent = t(decision.message === 'walk.done' ? 'floorWalk.roomDone' : decision.message);
    if (decision.shoot) await shoot();
  }

  update();
  while (running) {
    if (!busy) {
      try {
        await decide();
      } catch (error) {
        console.warn('Could not check the camera picture', error);
      }
    }
    await sleep(DECISION_MS);
  }
}

/** The room name buttons and a field for another name. */
function nameChoices(taken: readonly string[]): string {
  return `<div class="chips floor-walk-chips">${ROOM_NAMES.map((key) => {
    const name = freeName(t(key), taken);
    return `<button type="button" class="chip-button" data-name="${escapeHtml(name)}">${escapeHtml(name)}</button>`;
  }).join('')}</div>
    <form class="inline-form" data-role="other">
      <label class="field grow">${t('floorWalk.otherName')}<input name="name" maxlength="60"></label>
      <button class="secondary">${t('floorWalk.useName')}</button>
    </form>`;
}

/** Waits for a name: a button tapped or one typed. `cancel` resolves null. */
function waitForName(host: HTMLElement, taken: readonly string[], cancel: HTMLElement | null): Promise<string | null> {
  return new Promise((resolve) => {
    host
      .querySelectorAll<HTMLButtonElement>('[data-name]')
      .forEach((button) => button.addEventListener('click', () => resolve(button.dataset.name!)));
    $<HTMLFormElement>(host, '[data-role=other]').addEventListener('submit', (event) => {
      event.preventDefault();
      const input = (event.target as HTMLFormElement).elements.namedItem('name') as HTMLInputElement;
      const name = input.value.trim();
      if (name) resolve(freeName(name, taken));
    });
    cancel?.addEventListener('click', () => resolve(null));
  });
}

/** The screen before the camera: what the walk does, and the first room's name. Null when closed. */
function pickName(root: HTMLElement, title: string, project: string, taken: readonly string[]): Promise<string | null> {
  root.innerHTML = `<div class="coach">
      <div class="topbar"><button class="icon-button" data-act="close" aria-label="${t('common.close')}">${icons.close()}</button><span class="muted">${escapeHtml(project)}</span></div>
      <main class="content">
        <h1>${escapeHtml(title)}</h1>
        <p class="muted">${t('floorWalk.hint')}</p>
        <ol class="ar-prep"><li>${t('floorWalk.tip.1')}</li><li>${t('floorWalk.tip.2')}</li><li>${t('floorWalk.tip.3')}</li></ol>
        <h2 class="section-label">${t('floorWalk.firstRoom')}</h2>
        ${nameChoices(taken)}
      </main>
    </div>`;
  return waitForName(root, taken, $(root, '[data-act=close]'));
}

/** The next room's name, over the camera. Null when cancelled. */
function pickNameInline(host: HTMLElement, taken: readonly string[]): Promise<string | null> {
  host.innerHTML = `<p class="ar-step">${t('floorWalk.whichRoom')}</p>
    ${nameChoices(taken)}
    <button type="button" class="cap-button wide" data-act="cancel">${t('common.cancel')}</button>`;
  return waitForName(host, taken, $(host, '[data-act=cancel]'));
}

/** The small map: the route walked, colored by room, and where the phone is and looks. */
function drawMap(canvas: HTMLCanvasElement, tally: WalkTally, place: ArPlace | null) {
  const ratio = devicePixelRatio || 1;
  const size = Math.round(canvas.clientWidth * ratio);
  if (!size) return;
  if (canvas.width !== size || canvas.height !== size) [canvas.width, canvas.height] = [size, size];
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, size, size);
  const here = place ? cameraCenter(place) : null;
  const points = tally.route.map((p) => p.at);
  if (here) points.push([here[0], here[2]]);
  const at = mapView(points, size);
  g.lineWidth = 3 * ratio;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (let i = 1; i < tally.route.length; i++) {
    const [a, b] = [tally.route[i - 1], tally.route[i]];
    g.strokeStyle = ROOM_COLORS[b.room % ROOM_COLORS.length];
    g.beginPath();
    g.moveTo(...at(a.at));
    g.lineTo(...at(b.at));
    g.stroke();
  }
  if (!place || !here) return;
  const [x, y] = at([here[0], here[2]]);
  // Where the phone looks: a wedge along its heading (clockwise from the session's −Z, up on the map).
  const heading = (lookOf(place).headingDeg * Math.PI) / 180;
  const reach = 22 * ratio;
  const spread = 0.45;
  g.fillStyle = 'rgba(255,255,255,0.3)';
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x + reach * Math.sin(heading - spread), y - reach * Math.cos(heading - spread));
  g.lineTo(x + reach * Math.sin(heading + spread), y - reach * Math.cos(heading + spread));
  g.closePath();
  g.fill();
  g.fillStyle = '#fff';
  g.beginPath();
  g.arc(x, y, 5 * ratio, 0, 2 * Math.PI);
  g.fill();
}

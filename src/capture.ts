import { addShot, listShots, saveRoom, uid, type Room } from './db';
import { analyze, type FrameStats } from './quality';
import { createSensors } from './sensors';
import { Spot } from './spots';
import { decide, type Arrow, type GuidanceDecision } from './guidance';
import { decidePath, facingError } from './path';
import { decideOrbit, OrbitRingProgress } from './orbit';
import { KIND_PROFILES, kindOf, type OrbitRing, type PathPass } from './kinds';
import { angleDiff } from './sensors';
import { drawOverlay } from './overlay';
import { t, type MessageKey } from './i18n';
import { $ } from './html';
import { icons, openSheet } from './ui';
import { showCoach } from './views/coach';

/**
 * Guided capture screen. Three patterns, chosen by the kind of capture (`kinds.ts`):
 *   - sphere: photosphere at several places; wires the current place (`Spot`) to `decide()`.
 *   - path:   walking passes (stairs, facades); one photo per step, via `decidePath()`.
 *   - orbit:  rings around one object at three heights; wires the ring (`OrbitRingProgress`)
 *             to `decideOrbit()`.
 * Stores every photo locally and draws the AR overlay.
 */

const DECISION_MS = 150;

interface ImageCaptureLike {
  takePhoto(): Promise<Blob>;
}

export async function openCapture(root: HTMLElement, room: Room, onExit: () => void) {
  const kind = kindOf(room);
  const profile = KIND_PROFILES[kind];
  const isPath = profile.pattern === 'path';
  const isOrbit = profile.pattern === 'orbit';
  const plannedSteps = isPath ? profile.passes.length : isOrbit ? profile.rings.length : profile.recommendedSpots;
  /** What one step of the plan is called in the texts: a place, a pass or a ring. */
  const unit = isPath ? 'pass' : isOrbit ? 'ring' : 'place';
  const sensors = createSensors();
  const existing = await listShots(room.id);

  // The coach screen's button is the user gesture that sensor permission (iOS) and the camera need.
  await showCoach(root, room, () =>
    sensors.start().catch((error: unknown) => console.warn('Motion sensors unavailable', error)),
  );

  root.innerHTML = `
    <div class="capture">
      <video playsinline muted autoplay></video>
      <canvas class="overlay"></canvas>
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip"><span class="spot-label"></span><span class="segs" aria-hidden="true"></span></span>
        <span class="round-spacer"></span>
      </div>
      <div class="guide" role="status"><span class="arrow"></span><span class="msg">${t('capture.starting')}</span></div>
      <div class="cap-bottom">
        <div class="pass-hint" ${isPath || isOrbit ? '' : 'hidden'}></div>
        <div class="progress-row"><div class="progress"><div class="bar"></div></div><span class="dots"></span></div>
        <div class="controls">
          <button class="cap-button" data-act="finish">${t('capture.finish')}</button>
          <button class="shutter" data-act="shoot" aria-label="${t('capture.shoot')}"></button>
          <button class="cap-button" data-act="next" disabled>${t(isPath ? 'capture.nextPass' : isOrbit ? 'capture.nextRing' : 'capture.nextSpot')}</button>
        </div>
      </div>
      <div class="flash"></div>
    </div>`;

  const video = $<HTMLVideoElement>(root, 'video');
  const overlay = $<HTMLCanvasElement>(root, '.overlay');
  const msg = $(root, '.msg');
  const arrowEl = $(root, '.arrow');
  const spotLabel = $(root, '.spot-label');
  const segs = $(root, '.segs');
  const bar = $(root, '.bar');
  const dotsEl = $(root, '.dots');
  const flash = $(root, '.flash');
  const nextButton = $<HTMLButtonElement>(root, '[data-act=next]');
  const passHint = $(root, '.pass-hint');

  // Resuming always starts a new place after the ones already captured.
  let spotIndex = existing.length ? Math.max(...existing.map((s) => s.spot)) + 1 : 0;
  let spot: Spot | null = null;
  let ring: OrbitRingProgress | null = null;
  // Path pattern: the facing reference is the heading of the very first photo of the space.
  let referenceHeading: number | null = existing.find((s) => s.headingDeg != null)?.headingDeg ?? null;
  let headingAtLastShot: number | null = null;
  let shotsInPass = 0;
  let stream: MediaStream | null = null;
  let lastShotAt = -Infinity;
  let stepsAtLastShot = 0;
  let aligned = false;
  let busy = false;
  let running = true;
  /** While the "place done" sheet is open, nothing is shot automatically. */
  let paused = false;
  /** Places or passes whose "done" sheet was already shown. */
  const celebrated = new Set<number>();

  const exit = async () => {
    running = false;
    sensors.stop();
    stream?.getTracks().forEach((track) => track.stop());
    await saveRoom(room); // stamps updatedAt for "continue where you left off"
    onExit();
  };
  $(root, '[data-act=exit]').addEventListener('click', () => void exit());
  $(root, '[data-act=finish]').addEventListener('click', () => void exit());

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false,
    });
  } catch (error) {
    console.error('getUserMedia failed', error);
    msg.textContent = t('capture.noCamera');
    return;
  }
  video.srcObject = stream;
  await video.play();

  const ImageCaptureCtor = (window as unknown as { ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike })
    .ImageCapture;
  const imageCapture = ImageCaptureCtor ? new ImageCaptureCtor(stream.getVideoTracks()[0]) : null;

  const goNext = () => {
    spotIndex++;
    spot = null; // the next place starts facing wherever the user looks first
    ring = null; // the next ring starts wherever the user stands
    shotsInPass = 0;
    stepsAtLastShot = sensors.state.steps;
    updateHud();
  };
  nextButton.addEventListener('click', goNext);

  /** Bottom sheet shown once when a place or pass has enough photos. */
  function celebrate(count: number) {
    celebrated.add(spotIndex);
    paused = true;
    navigator.vibrate?.([40, 60, 40]);
    const n = spotIndex + 1;
    const hasNext = n < plannedSteps;
    const canAddMore = unit === 'place'; // extra photosphere places help; passes and rings are a fixed plan
    const title = hasNext ? t(`capture.${unit}Done`, { n }) : t('capture.allDone');
    const nextCard = (heading: string, hint: string) =>
      `<div class="card row-card"><span class="grow"><strong>${heading}</strong><span class="muted small">${hint}</span></span></div>`;
    const walk =
      hasNext && unit === 'place'
        ? nextCard(t('capture.walkTo', { n: n + 1 }), t('capture.walkTo.hint'))
        : hasNext && unit === 'ring'
          ? nextCard(t('capture.nextRingIs', { n: n + 1 }), t(`ring.${profile.rings[n].id}`))
          : !hasNext && canAddMore
            ? `<p class="muted">${t('capture.allDone.hint')}</p>`
            : '';
    const primary = hasNext
      ? `<button class="primary" data-act="go">${t(`capture.go${unit === 'place' ? 'Place' : unit === 'pass' ? 'Pass' : 'Ring'}`, { n: n + 1 })}</button>`
      : `<button class="primary" data-act="done">${t('capture.finish')}</button>`;
    const { sheet, close } = openSheet(
      `<div class="sheet-form">
        <div class="done-head"><span class="done-mark">${icons.check()}</span>
          <span><h2>${title}</h2><span class="muted">${t(unit === 'pass' ? 'capture.doneSummaryPass' : unit === 'ring' ? 'capture.doneSummaryRing' : 'capture.doneSummary', { count })}</span></span></div>
        ${walk}
        <div class="actions">
          ${primary}
          <div class="actions-row">
            <button class="secondary" data-act="cancel">${t('capture.keepHere')}</button>
            ${
              hasNext
                ? `<button class="secondary" data-act="done">${t('capture.finishForNow')}</button>`
                : canAddMore
                  ? `<button class="secondary" data-act="go">${t('capture.nextSpot')}</button>`
                  : ''
            }
          </div>
        </div>
      </div>`,
      title,
      () => (paused = false),
    );
    sheet.querySelectorAll('[data-act=go]').forEach((b) => b.addEventListener('click', () => (close(), goNext())));
    sheet.querySelectorAll('[data-act=done]').forEach((b) => b.addEventListener('click', () => (close(), void exit())));
  }

  $(root, '[data-act=shoot]').addEventListener('click', () => void shoot(false, null));

  /** Full-resolution photo via ImageCapture when available, otherwise the current video frame. */
  async function grabFullResolution(): Promise<{ blob: Blob; width: number; height: number }> {
    if (imageCapture) {
      try {
        const blob = await imageCapture.takePhoto();
        const bitmap = await createImageBitmap(blob);
        const result = { blob, width: bitmap.width, height: bitmap.height };
        bitmap.close();
        return result;
      } catch (error) {
        console.warn('takePhoto failed, falling back to the video frame', error);
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.95),
    );
    return { blob, width: canvas.width, height: canvas.height };
  }

  async function shoot(auto: boolean, stats: FrameStats | null) {
    if (busy) return;
    busy = true;
    // Pose at the moment of the shot, before the slow full-resolution capture.
    const { headingDeg, pitchDeg, steps } = sensors.state;
    try {
      const frame = stats ?? analyze(video);
      const { blob, width, height } = await grabFullResolution();
      await addShot({
        id: uid(),
        roomId: room.id,
        blob,
        width,
        height,
        takenAt: Date.now(),
        headingDeg,
        pitchDeg,
        spot: spotIndex,
        sharpness: frame.sharpness,
        stepsSinceLast: steps - stepsAtLastShot,
        auto,
      });
      if (spot && headingDeg != null && pitchDeg != null) spot.markShot(headingDeg, pitchDeg);
      if (ring && headingDeg != null) ring.markShot(headingDeg);
      if (headingDeg != null) referenceHeading ??= headingDeg;
      headingAtLastShot = headingDeg;
      shotsInPass++;
      stepsAtLastShot = steps;
      lastShotAt = performance.now();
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

  function showArrow(arrow: Arrow) {
    arrowEl.className = arrow ? `arrow ${arrow}` : 'arrow';
  }

  /** Current pass of the path pattern; extra passes beyond the plan repeat the last one. */
  function currentPass(): PathPass {
    return profile.passes[Math.min(spotIndex, profile.passes.length - 1)];
  }

  /** Current ring of the orbit pattern; extra rings beyond the plan repeat the last one. */
  function currentRing(): OrbitRing {
    return profile.rings[Math.min(spotIndex, profile.rings.length - 1)];
  }

  function updateHud() {
    segs.innerHTML = Array.from(
      { length: plannedSteps },
      (_, i) => `<span class="${i < spotIndex ? 'seg-done' : i === spotIndex ? 'seg-now' : ''}"></span>`,
    ).join('');
    if (isPath) {
      const pass = currentPass();
      spotLabel.textContent = t('capture.pass', { pass: spotIndex + 1, total: profile.passes.length });
      passHint.textContent = t(`pass.${kind}.${pass.id}` as MessageKey);
      dotsEl.textContent = t('capture.shots', { count: shotsInPass, min: pass.minShots });
      bar.style.width = `${Math.round(Math.min(1, shotsInPass / pass.minShots) * 100)}%`;
      const hasNext = spotIndex + 1 < profile.passes.length;
      nextButton.disabled = !hasNext || shotsInPass < pass.minShots / 2;
      nextButton.classList.toggle('highlight', hasNext && shotsInPass >= pass.minShots);
      if (shotsInPass >= pass.minShots && !celebrated.has(spotIndex)) celebrate(shotsInPass);
      return;
    }
    if (isOrbit) {
      const plan = currentRing();
      spotLabel.textContent = t('capture.ring', { ring: spotIndex + 1, total: profile.rings.length });
      passHint.textContent = t(`ring.${plan.id}`);
      dotsEl.textContent = t('capture.dots', { done: ring?.doneCount ?? 0, total: plan.slots });
      bar.style.width = `${Math.round((ring?.progress() ?? 0) * 100)}%`;
      const hasNext = spotIndex + 1 < profile.rings.length;
      nextButton.disabled = !hasNext || !ring || ring.progress() < 0.5;
      nextButton.classList.toggle('highlight', hasNext && !!ring && ring.doneCount >= plan.minShots);
      if (ring?.complete && !celebrated.has(spotIndex)) celebrate(ring.doneCount);
      return;
    }
    spotLabel.textContent = t('capture.spot', { spot: spotIndex + 1, total: profile.recommendedSpots });
    const total = spot?.targets.length ?? 0;
    dotsEl.textContent = total ? t('capture.dots', { done: spot?.doneCount ?? 0, total }) : '';
    bar.style.width = `${Math.round((spot?.progress() ?? 0) * 100)}%`;
    nextButton.disabled = !spot || spot.progress() < 0.5;
    nextButton.classList.toggle('highlight', !!spot?.complete);
    if (spot?.complete && !celebrated.has(spotIndex)) celebrate(spot.doneCount);
  }

  function decideSphere(frame: FrameStats): GuidanceDecision {
    const s = sensors.state;
    if (!spot && s.headingDeg != null) spot = new Spot(spotIndex, s.headingDeg);
    const aim =
      spot && s.headingDeg != null && s.pitchDeg != null ? spot.nearestPending(s.headingDeg, s.pitchDeg) : null;
    const decision = decide({
      frame,
      sensorsAvailable: s.available,
      rotationRateDps: s.rotationRateDps,
      msSinceLastShot: performance.now() - lastShotAt,
      aim,
      spotsDone: spotIndex,
      recommendedSpots: profile.recommendedSpots,
    });
    aligned = !!aim && decision.message !== 'guide.aimDot';
    return decision;
  }

  function decideWalk(frame: FrameStats): GuidanceDecision {
    const s = sensors.state;
    const pass = currentPass();
    const facing =
      pass.facingOffsetDeg != null && s.headingDeg != null && referenceHeading != null
        ? facingError(s.headingDeg, referenceHeading, pass.facingOffsetDeg)
        : null;
    const decision = decidePath({
      frame,
      sensorsAvailable: s.available,
      rotationRateDps: s.rotationRateDps,
      msSinceLastShot: performance.now() - lastShotAt,
      shotsInPass,
      minShotsInPass: pass.minShots,
      isLastPass: spotIndex + 1 >= profile.passes.length,
      stepsSinceLast: s.steps - stepsAtLastShot,
      turnSinceLastDeg:
        s.headingDeg != null && headingAtLastShot != null ? angleDiff(s.headingDeg, headingAtLastShot) : 0,
      facingErrorDeg: facing,
    });
    aligned = decision.shoot || decision.message === 'guide.shooting';
    return decision;
  }

  function decideRing(frame: FrameStats): GuidanceDecision {
    const s = sensors.state;
    if (!ring && s.headingDeg != null) ring = new OrbitRingProgress(currentRing(), s.headingDeg);
    const aim = ring && s.headingDeg != null ? ring.nearestPending(s.headingDeg) : null;
    const decision = decideOrbit({
      frame,
      sensorsAvailable: s.available,
      rotationRateDps: s.rotationRateDps,
      msSinceLastShot: performance.now() - lastShotAt,
      ring: currentRing(),
      pitchDeg: s.pitchDeg,
      aim,
      isLastRing: spotIndex + 1 >= profile.rings.length,
    });
    aligned = decision.shoot || decision.message === 'guide.shooting';
    return decision;
  }

  function decisionTick() {
    if (!running) return;
    if (!paused && !busy && video.readyState >= 2) {
      const frame = analyze(video);
      const decision = isPath ? decideWalk(frame) : isOrbit ? decideRing(frame) : decideSphere(frame);
      msg.textContent = t(decision.message);
      showArrow(decision.arrow);
      updateHud();
      if (decision.shoot) void shoot(true, frame);
    }
    setTimeout(decisionTick, DECISION_MS);
  }

  function drawLoop() {
    if (!running) return;
    drawOverlay(overlay, spot, sensors.state, aligned, ring);
    requestAnimationFrame(drawLoop);
  }

  updateHud();
  decisionTick();
  drawLoop();
}

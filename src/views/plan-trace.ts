import { cameraCenter, turnRate, worldRay, type ArRay } from '../ar';
import { anchorHold, enoughAnchors, followAnchors } from '../anchor-follow';
import { columnFrom, COLUMNS, columnSides, type ColumnShape, type Point } from '../plan-columns';
import type { ArAnchor, ArSession } from '../ar-session';
import type { Vec3 } from '../hull';
import {
  aimAtCornerTop,
  aimOnFloor,
  aimOnWalls,
  cornerAction,
  cornerFromSights,
  cornerFromWalls,
  flatDistance,
  floorHeight,
  heightAlongWall,
  openingAction,
  openingBetween,
  openingOutline,
  PLAN,
  planGuide,
  realign,
  realignment,
  segmentOnScreen,
  trackingJumped,
  wallPickStep,
  type CornerTop,
  type FloorAim,
  type Opening,
  type OpeningKind,
  type OpeningStyle,
  type PlanPhase,
  type SightCorner,
  type TopShape,
  type TrackedPose,
  type Vec2,
  type WallAim,
  type WallsCorner,
} from '../floor-plan';
import { t, type MessageKey } from '../i18n';
import { findCorners, findWalls, snapCorner, WallHits, type FoundCorner } from '../wall-finder';
import { $ } from '../html';
import { icons } from '../ui';
import type { SessionTrace } from '../room-trace';
import {
  addWallPoints,
  wallSegments,
  wallTraceShape,
  wallTraceStep,
  type TracedWall,
  type WallTraceStep,
} from '../wall-trace';

/**
 * Tracing a room with AR tracking (`floor-plan.ts` holds every rule), over a running AR session:
 * an aim circle in the middle, the outline drawn over the floor as it grows, and one main button
 * whose action follows the step (add a corner, close, set the height, mark a door or window
 * corner). Used alone to draw a floor plan (`plan-draw.ts`) and at the start of a room's walk
 * (`ar-walk.ts`). It lays its own layer over the capture screen and takes the session's frames
 * until it ends; the caller keeps the session. Device code, kept thin.
 *
 * A corner hidden behind furniture is taken from two sights of its vertical edge. Each corner is
 * anchored where it was marked, on phones that offer AR anchors, and follows its anchor as ARCore
 * corrects its map (`anchor-follow.ts`): the outline stays on the room through a short loss of
 * the tracking or a jump. Turning too fast is warned about before the tracking loses itself; when
 * the anchors do not hold it (or the phone has none and the tracking lost itself or jumped), the
 * outline can be realigned by aiming again at the last two corners. Leaving before the outline is
 * closed keeps its corners in memory (`draftKey`), and the next trace of that room goes on from
 * them once they are realigned the same way. While corners are traced, the surfaces the tracking
 * hits are kept and the room's walls and corners found from them (`wall-finder.ts`), even behind
 * furniture or round a column: aiming near a found corner takes it with one tap, and aiming by
 * hand stays for the rest. Under a sloping ceiling the height is taken at each
 * corner, by aiming at the top of its vertical edge. Once the outline is closed, columns may be
 * marked (`plan-columns.ts`): one corner of a column in a corner of the room, two of one against
 * a wall, three of one standing on its own. An arch is a third kind of opening, round or
 * flat on top; a round one is drawn over the camera with its curve.
 *
 * The outline is taken wall by wall by default (`wall-trace.ts`): going round the room, two
 * points at the foot of each wall, near its two ends; the corners are where each wall meets the
 * next, computed even behind furniture, and the room closes once every wall is marked over a
 * long enough stretch. A small plan shows the walls and corners from above as they come in. Tracing
 * corner by corner (the three ways above) is the other choice, offered before the first mark.
 */

/** An outline left before it was closed: its floor and corners, in the space of the session it was traced in. */
interface Draft {
  corners: Vec3[];
}

/** Outlines left unclosed, by `draftKey`: kept while the app is open, never stored. */
const drafts = new Map<string, Draft>();

/** A corner's anchor: asked for, then made (null when the phone offers none), or dropped with its corner. */
interface AnchorSlot {
  anchor: ArAnchor | null;
  dropped: boolean;
}

/** How often the floor is looked for while it is not known (ms). */
const FLOOR_SEARCH_MS = 250;
/** How often the walls and corners are looked for again from the hits kept (ms). */
const FIND_CORNERS_MS = 1000;

export interface TraceOptions {
  /** Outdoor spaces have no ceiling: the height step is left out. */
  outdoor: boolean;
  /** Whether it can be skipped before the first corner (the walk then goes on without it). */
  skippable: boolean;
  /** The finishing button's text, after the doors and windows. */
  doneLabel: MessageKey;
  /** Which room's unclosed outline to go on from, and to keep when left unclosed. */
  draftKey?: string;
  /** Shown before the step in the top chip: which room this is, when a floor is traced room by room. */
  heading?: string;
  /** The skip button's text, when `skippable`. */
  skipLabel?: MessageKey;
}

/** Aiming the last two corners again to move the outline back onto the room. */
interface Realigning {
  /** The last corner and the one before it, as marked. */
  marked: [Vec3, Vec3];
  /** Where they were aimed at now, in that order. */
  picks: Vec3[];
  /** Going on from an outline of an earlier session (nothing of it lines up yet). */
  resumed: boolean;
  /** The floor is looked for again first: its height may have moved with the tracking. */
  floorKnown: boolean;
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
      <canvas class="mini-plan" aria-hidden="true" hidden></canvas>
      <div class="aim" aria-hidden="true"></div>
      <div class="aim-readout" aria-live="off"></div>
      <div class="cap-top">
        <button class="round" data-act="exit" aria-label="${t('capture.exit')}">${icons.close()}</button>
        <span class="cap-chip"><span class="phase-label">${t('plan.phase.floor')}</span></span>
        <button class="round" data-act="undo" aria-label="${t('plan.undo')}" disabled>${icons.back()}</button>
      </div>
      <div class="guide" role="status"><span class="msg">${t('plan.guide.floor')}</span></div>
      <div class="cap-bottom">
        <button class="cap-chip realign" data-act="realign" hidden>${t('plan.realign')}</button>
        <div class="segmented way-toggle" role="radiogroup" aria-label="${t('plan.way')}" hidden>
          <button role="radio" aria-checked="true" data-way="walls">${t('plan.wayWalls')}</button>
          <button role="radio" aria-checked="false" data-way="corners">${t('plan.wayCorners')}</button>
        </div>
        <div class="segmented corner-toggle" role="radiogroup" aria-label="${t('plan.cornerKind')}" hidden>
          <button role="radio" aria-checked="true" data-corner="visible">${t('plan.cornerVisible')}</button>
          <button role="radio" aria-checked="false" data-corner="hidden">${t('plan.cornerHidden')}</button>
          <button role="radio" aria-checked="false" data-corner="walls">${t('plan.cornerWalls')}</button>
        </div>
        <button class="cap-chip roof-toggle" data-act="roof" aria-pressed="false" hidden>${t('plan.roofTranslucent')}</button>
        <div class="segmented ceiling-toggle" role="radiogroup" aria-label="${t('plan.ceilingKind')}" hidden>
          <button role="radio" aria-checked="true" data-ceiling="flat">${t('plan.ceilingFlat')}</button>
          <button role="radio" aria-checked="false" data-ceiling="sloped">${t('plan.ceilingSloped')}</button>
        </div>
        <div class="segmented top-toggle" role="radiogroup" aria-label="${t('plan.archTop')}" hidden>
          <button role="radio" aria-checked="true" data-top="round">${t('plan.archRound')}</button>
          <button role="radio" aria-checked="false" data-top="flat">${t('plan.archFlat')}</button>
        </div>
        <div class="segmented kind-toggle" role="radiogroup" aria-label="${t('plan.openingKind')}" hidden>
          <button role="radio" aria-checked="true" data-kind="door">${t('plan.door')}</button>
          <button role="radio" aria-checked="false" data-kind="window">${t('plan.window')}</button>
          <button role="radio" aria-checked="false" data-kind="arch">${t('plan.arch')}</button>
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
  const topToggle = $(layer, '.top-toggle');
  const cornerToggle = $(layer, '.corner-toggle');
  const wayToggle = $(layer, '.way-toggle');
  const miniPlan = $<HTMLCanvasElement>(layer, '.mini-plan');
  const ceilingToggle = $(layer, '.ceiling-toggle');
  const roofToggle = $<HTMLButtonElement>(layer, '[data-act=roof]');
  const realignButton = $<HTMLButtonElement>(layer, '[data-act=realign]');
  const flash = $(layer, '.flash');

  let running = true;
  let phase: PlanPhase = 'floor';
  let floorY = 0;
  const corners: Vec3[] = [];
  let heightM: number | null = null;
  // A sloping ceiling: its height over each corner, taken in the corners' order.
  let slopedCeiling = false;
  const cornerHeights: number[] = [];
  // A translucent roof (a covered patio): its height is taken as any ceiling's.
  let translucentRoof = false;
  // Columns marked, and the corners of the one being marked (on the floor, session space).
  const columns: Vec3[][] = [];
  const columnTaps: Vec3[] = [];
  let columnShape: ColumnShape | null = null;
  const openings: Opening[] = [];
  let openingKind: OpeningKind = 'door';
  // An arch's top: round by default, the shape a rectangle could not give before arches.
  let archTop: TopShape = 'round';
  const openingStyle = (): OpeningStyle =>
    openingKind === 'arch' ? { kind: 'arch', top: archTop } : { kind: openingKind };
  let openingStart: WallAim | null = null;
  // How the next corner is taken: on the floor; from two sights of its edge above furniture, and
  // the first sight once taken; or from its two walls when its whole edge is hidden, and the
  // points at the walls' feet taken so far.
  let cornerMode: 'visible' | 'hidden' | 'walls' = 'visible';
  let firstSight: ArRay | null = null;
  const wallPicks: Vec3[] = [];
  let realigning: Realigning | null = null;
  // Tracing wall by wall (the default) or corner by corner; the walls marked so far, in order round
  // the room, the first point of the wall being marked, the walls before each change (for undo),
  // and the step the aim gives now.
  let way: 'walls' | 'corners' = 'walls';
  let tracedWalls: TracedWall[] = [];
  let wallPoint: Vec2 | null = null;
  const wallHistory: TracedWall[][] = [];
  let wallsStep: WallTraceStep | null = null;
  let canCloseWalls = false;
  const draft = options.draftKey ? drafts.get(options.draftKey) : undefined;
  // What the aim gives this frame, kept for the button taps.
  let ray: ArRay | null = null;
  let floorAim: FloorAim | null = null;
  let wallAim: WallAim | null = null;
  let sightCorner: SightCorner | null = null;
  let wallsCorner: WallsCorner | null = null;
  let cornerTop: CornerTop | null = null;
  // Watching the tracking: how fast the phone turns, and whether it lost itself or jumped.
  let turnFrom: TrackedPose | null = null;
  let turnDps = 0;
  let lastTracked: TrackedPose | null = null;
  let lostSince: number | null = null;
  let seenResets = ar.resets;
  let suspect = false;
  // Each corner's anchor, in the corners' order; since when too few of them are tracked (the
  // camera tracked); whether the tracking was lost or jumped since the anchors were last checked;
  // whether slipped anchors were warned about.
  const anchorSlots: AnchorSlot[] = [];
  let shortSince: number | null = null;
  let disturbed = false;
  let slipWarned = false;
  // A message shown instead of the guide's for a while (ms, page clock).
  let notice: { text: string; until: number } | null = null;
  let canTap = false;
  let closes = false;
  let shownMessage: string | null = null;
  // Corners found from the walls: the hits kept, what they gave last, when, and the one the aim is on.
  const wallHits = new WallHits();
  let foundCorners: FoundCorner[] = [];
  let foundAt = 0;
  let foundFrom = 0;
  let snapped: Vec3 | null = null;

  const closed = () => phase === 'columns' || phase === 'height' || phase === 'openings';
  /** The outline seen from above, for the columns. */
  const flatOutline = () => corners.map((c): Point => [c[0], c[2]]);
  /** A column's footprint on the floor, in session space. */
  const onFloor = (points: readonly Point[]) => points.map(([x, z]): Vec3 => [x, floorY, z]);
  /** The column the taps so far and `next` would give. */
  const columnWith = (next: Vec3 | null): ColumnShape | null => {
    const taps = next ? [...columnTaps, next] : columnTaps;
    return taps.length
      ? columnFrom(
          taps.map((p): Point => [p[0], p[2]]),
          flatOutline(),
        )
      : null;
  };
  /** Where the next column corner would be: the aim, or a corner found from the walls near it. */
  const columnAim = (): Vec3 | null => (floorAim?.usable ? (snapped ?? floorAim.point) : null);
  /** Leaves the columns step for the next one. */
  const afterColumns = () => setPhase(outdoor ? 'openings' : 'height');
  /** Whether every corner of a sloping ceiling has its height. */
  const slopeTaken = () => slopedCeiling && corners.length > 0 && cornerHeights.length === corners.length;
  const traced = (openingsMarked: boolean): SessionTrace => ({
    floorY,
    corners: corners.map((c): Vec3 => [c[0], c[1], c[2]]),
    heightM,
    ...(slopeTaken() ? { cornerHeightsM: [...cornerHeights] } : {}),
    ...(translucentRoof ? { ceiling: 'translucent' as const } : {}),
    ...(columns.length ? { columns: columns.map((c) => c.map((p): Vec3 => [p[0], p[1], p[2]])) } : {}),
    openings: [...openings],
    openingsMarked,
  });
  /** The ceiling over a point of a traced wall, once taken: a round arch's top stays under it. */
  const ceilingAt = (wall: number, alongM: number) =>
    heightAlongWall(
      {
        corners: corners.map((c): Vec2 => [c[0], c[2]]),
        heightM,
        ...(slopeTaken() ? { cornerHeightsM: cornerHeights } : {}),
      },
      wall,
      alongM,
    );
  /** The opening between its first corner and the aim, as the style being marked gives it. */
  const pendingOpening = (start: WallAim, aim: WallAim) =>
    openingBetween(start, aim, corners, openingStyle(), PLAN, ceilingAt);
  /** Drops the ceiling's height, flat or sloping. */
  const clearHeight = () => {
    heightM = null;
    cornerHeights.length = 0;
  };

  let settle: (outcome: TraceOutcome) => void = () => undefined;
  const outcome = new Promise<TraceOutcome>((resolve) => (settle = resolve));
  const previousFrame = ar.onFrame;
  const finish = (result: TraceOutcome) => {
    if (!running) return;
    running = false;
    dropAnchors();
    if (options.draftKey) {
      // An unclosed outline is kept to go on from; a closed one is in the trace.
      const unclosed = result.action === 'exit' && !closed() && corners.length >= 2;
      if (unclosed) drafts.set(options.draftKey, { corners: corners.map((c): Vec3 => [c[0], c[1], c[2]]) });
      else if (!(result.action === 'exit' && !corners.length && draft)) drafts.delete(options.draftKey);
    }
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
    firstSight = null;
    wallPicks.length = 0;
    columnTaps.length = 0;
    columnShape = null;
    updateButtons();
  };

  /** A corner from its walls: the point asked for next. */
  const wallStep = () => wallPickStep(corners.length > 0, wallPicks.length);
  /** A corner from its walls: the point on the same wall the aim must be clear of, if any. */
  const sameWallPoint = (): Vec3 | null => {
    const step = wallStep();
    if (step.again) return wallPicks.at(-1)!;
    return step.wall === 'coming' && corners.length ? corners.at(-1)! : null;
  };
  /** The corner a tap would add now, however it is being taken; null while none is usable. */
  const pendingCorner = (): Vec3 | null => {
    if (cornerMode === 'hidden') return sightCorner?.usable ? sightCorner.point : null;
    if (cornerMode === 'walls') return wallStep().last && wallsCorner?.usable ? wallsCorner.point : null;
    return floorAim?.usable ? (snapped ?? floorAim.point) : null;
  };

  const showNotice = (text: string, ms: number) => (notice = { text, until: performance.now() + ms });

  /** Anchors a corner just added, so it stays on the room as the tracking corrects itself. */
  const anchorCorner = (point: Vec3) => {
    const slot: AnchorSlot = { anchor: null, dropped: false };
    anchorSlots.push(slot);
    void ar.anchor(point).then((anchor) => {
      if (slot.dropped || !running) anchor?.remove();
      else slot.anchor = anchor;
    });
  };
  /** Drops the anchors of the corners from `from` on. */
  const dropAnchors = (from = 0) => {
    for (const slot of anchorSlots.splice(from)) {
      slot.dropped = true;
      slot.anchor?.remove();
    }
  };
  /** Anchors every corner again where it is now: after the outline was moved by hand. */
  const reanchor = () => {
    dropAnchors();
    for (const c of corners) anchorCorner(c);
  };
  /**
   * Moves the corners, and the floor under them, to where their anchors are this frame; the
   * columns, which have no anchors, move with the corners as one piece.
   */
  const followCorners = () => {
    if (realigning || !anchorSlots.some((s) => s.anchor)) return;
    const loose = [...columns.flat(), ...columnTaps];
    const followed = followAnchors(
      [...corners, ...loose],
      [...corners.map((_, i) => anchorSlots[i]?.anchor?.position ?? null), ...loose.map(() => null)],
    );
    let k = corners.length;
    corners.splice(0, corners.length, ...followed.points.slice(0, k));
    for (const column of columns) column.forEach((_, i) => (column[i] = followed.points[k++]));
    columnTaps.forEach((_, i) => (columnTaps[i] = followed.points[k++]));
    floorY += followed.dy;
  };

  /** Looks for the floor (a surface well below the phone under the aim) while `wanted` holds. */
  const searchFloor = (wanted: () => boolean, found: (y: number) => void) => {
    void (async () => {
      while (running && wanted()) {
        const now = ar.now;
        if (now) {
          const hit = await ar.hitTest(worldRay(now.place, 0.5, 0.5));
          const y = floorHeight(cameraCenter(now.place), hit);
          if (y != null && running && wanted()) return found(y);
        }
        await new Promise((resolve) => setTimeout(resolve, FLOOR_SEARCH_MS));
      }
    })();
  };

  const startRealigning = (resumed: boolean) => {
    const marked: [Vec3, Vec3] = [corners.at(-1)!, corners.at(-2)!];
    const job: Realigning = { marked, picks: [], resumed, floorKnown: resumed };
    realigning = job;
    openingStart = null;
    firstSight = null;
    wallPicks.length = 0;
    suspect = false;
    notice = null;
    if (!resumed) {
      searchFloor(
        () => realigning === job && !job.floorKnown,
        (y) => {
          floorY = y;
          job.floorKnown = true;
          pulse();
          updateButtons();
        },
      );
    }
    updateButtons();
  };

  /** Whether an outline is being traced over the room (it can be off the room). */
  const outlineShown = () => corners.length >= 2 && phase !== 'floor' && !realigning;

  /** The tracking lost itself or jumped: the outline may no longer sit on the room. */
  const flagLost = () => {
    if (!outlineShown()) return;
    suspect = true;
    showNotice(t('plan.guide.lost'), 6000);
    updateButtons();
  };

  /** Whether anything of the outline was marked yet, wall by wall or corner by corner. */
  const started = () =>
    corners.length > 0 || tracedWalls.length > 0 || !!wallPoint || !!firstSight || wallPicks.length > 0;
  /** Tracing wall by wall, before the room is closed. */
  const byWalls = () => phase === 'corners' && way === 'walls';

  /** Before the first corner, a trace that may be skipped offers to. */
  const offersSkip = () =>
    options.skippable && !realigning && (phase === 'floor' || (phase === 'corners' && !started()));

  const updateButtons = () => {
    kindToggle.hidden = phase !== 'openings' || !!realigning;
    topToggle.hidden = kindToggle.hidden || openingKind !== 'arch';
    cornerToggle.hidden = phase !== 'corners' || !!realigning || way === 'walls';
    wayToggle.hidden = phase !== 'corners' || !!realigning || started();
    ceilingToggle.hidden = phase !== 'height' || !!realigning;
    roofToggle.hidden = ceilingToggle.hidden;
    realignButton.hidden = phase === 'floor' || !!realigning || corners.length < 2;
    realignButton.classList.toggle('attention', suspect);
    if (realigning) {
      undoButton.disabled = !realigning.picks.length;
      secondButton.hidden = false;
      secondButton.disabled = false;
      secondButton.textContent = t(realigning.resumed ? 'plan.startOver' : 'common.cancel');
      mainButton.textContent = t('plan.markRealign');
      phaseLabel.textContent = t('plan.realign');
      return;
    }
    undoButton.disabled =
      phase === 'floor' ||
      (byWalls() && !wallPoint && !wallHistory.length) ||
      (phase === 'corners' && way === 'corners' && !corners.length && !firstSight && !wallPicks.length);
    secondButton.hidden = phase === 'floor' && !offersSkip();
    if (offersSkip()) {
      secondButton.textContent = t(options.skipLabel ?? 'plan.skipTrace');
      secondButton.disabled = false;
    } else if (byWalls()) {
      secondButton.textContent = t('plan.close');
      secondButton.disabled = !canCloseWalls;
    } else if (phase === 'corners') {
      secondButton.textContent = t('plan.close');
      secondButton.disabled = corners.length < 3;
    } else if (phase === 'columns') {
      secondButton.textContent = t(columnTaps.length ? 'plan.columnDone' : 'plan.columnsDone');
      secondButton.disabled = columnTaps.length > 0 && !columnShape?.ok;
    } else if (phase === 'height') {
      secondButton.textContent = t('plan.skip');
      secondButton.disabled = false;
    } else if (phase === 'openings') {
      secondButton.textContent = t(options.doneLabel);
      secondButton.disabled = !!openingStart;
    }
    if (byWalls()) {
      mainButton.textContent = t(wallPoint ? 'plan.walls.markSecond' : 'plan.walls.mark');
    } else if (phase === 'corners') {
      mainButton.textContent = t(
        closes
          ? 'plan.close'
          : cornerMode === 'hidden' && !firstSight
            ? 'plan.markSight'
            : cornerMode === 'walls' && !wallStep().last
              ? 'plan.markWall'
              : 'plan.addCorner',
      );
    } else if (phase === 'columns') mainButton.textContent = t('plan.markColumn');
    else if (phase === 'height') mainButton.textContent = t(slopedCeiling ? 'plan.markTop' : 'plan.setHeight');
    else if (phase === 'openings') mainButton.textContent = t(openingStart ? 'plan.markEnd' : 'plan.markStart');
    const step = byWalls()
      ? t('plan.wallsCount', { count: tracedWalls.length })
      : phase === 'corners'
        ? t('plan.corners', { count: corners.length })
        : phase === 'openings'
          ? t('plan.openings', { count: openings.length })
          : phase === 'columns'
            ? t('plan.columns', { count: columns.length })
            : phase === 'height' && slopedCeiling
              ? t('plan.slopeCorner', { n: Math.min(cornerHeights.length + 1, corners.length), total: corners.length })
              : t(`plan.phase.${phase}`);
    phaseLabel.textContent = options.heading ? `${options.heading} · ${step}` : step;
  };

  const closeOutline = () => {
    pulse();
    setPhase('columns');
  };

  /** Closes a room traced wall by wall: its corners become the outline's, each anchored. */
  const closeWalls = () => {
    const outline = wallTraceShape(tracedWalls).outline;
    if (!outline) return;
    corners.splice(0, corners.length, ...outline.map(([x, z]): Vec3 => [x, floorY, z]));
    reanchor();
    closeOutline();
  };

  mainButton.addEventListener('click', () => {
    if (!canTap) return;
    if (realigning) return takeRealignPick(realigning);
    // Going on after a warning means the outline still lines up.
    suspect = false;
    if (byWalls()) {
      if (!floorAim?.usable || !ray) return;
      const point: Vec2 = [floorAim.point[0], floorAim.point[2]];
      if (!wallPoint) wallPoint = point;
      else {
        // The phone is on the room's side of the wall: the wall's line faces it.
        wallHistory.push(tracedWalls);
        tracedWalls = addWallPoints(tracedWalls, wallPoint, point, [ray.origin[0], ray.origin[2]]).walls;
        wallPoint = null;
      }
      pulse();
    } else if (phase === 'corners' && cornerMode === 'hidden' && !firstSight && ray) {
      firstSight = ray;
      pulse();
    } else if (phase === 'corners' && cornerMode === 'walls' && !wallStep().last) {
      if (!floorAim?.usable) return;
      wallPicks.push(floorAim.point);
      pulse();
    } else if (phase === 'corners') {
      const point = pendingCorner();
      if (!point) return;
      if (closes) return closeOutline();
      corners.push(point);
      anchorCorner(point);
      // Most corners are in view: after a hidden one, the next is taken on the floor again.
      setCornerMode('visible');
      pulse();
    } else if (phase === 'columns') {
      const point = columnAim();
      if (!point || columnTaps.length >= 3 || columns.length >= COLUMNS.maxColumns) return;
      columnTaps.push(point);
      columnShape = columnWith(null);
      pulse();
    } else if (phase === 'height' && slopedCeiling) {
      if (!cornerTop?.usable) return;
      cornerHeights.push(Math.round(cornerTop.heightM * 1000) / 1000);
      pulse();
      if (slopeTaken()) {
        heightM = Math.max(...cornerHeights);
        setPhase('openings');
      }
    } else if (phase === 'height' && wallAim) {
      heightM = wallAim.heightM;
      pulse();
      setPhase('openings');
    } else if (phase === 'openings' && wallAim) {
      if (!openingStart) openingStart = wallAim;
      else {
        const opening = pendingOpening(openingStart, wallAim);
        if (!opening) return;
        openings.push(opening);
        openingStart = null;
      }
      pulse();
    }
    updateButtons();
  });

  /** A tap while realigning: the last corner, then the one before; with both, the outline moves. */
  function takeRealignPick(job: Realigning) {
    if (!floorAim?.usable) return;
    job.picks.push(floorAim.point);
    pulse();
    if (job.picks.length === 2) {
      const move = realignment(job.marked, [job.picks[0], job.picks[1]]);
      if (!move) {
        job.picks = [];
        showNotice(t('plan.guide.realignMismatch'), 4000);
      } else {
        corners.splice(0, corners.length, ...realign(corners, move, floorY));
        for (const column of columns) column.splice(0, column.length, ...realign(column, move, floorY));
        columnTaps.splice(0, columnTaps.length, ...realign(columnTaps, move, floorY));
        realigning = null;
        reanchor();
      }
    }
    updateButtons();
  }

  secondButton.addEventListener('click', () => {
    if (realigning) {
      if (realigning.resumed) {
        // Start over: the earlier outline is dropped.
        corners.length = 0;
        columns.length = 0;
        dropAnchors();
        openings.length = 0;
        clearHeight();
        setPhase('corners');
      }
      realigning = null;
      updateButtons();
      return;
    }
    if (offersSkip()) finish({ action: 'skip' });
    else if (byWalls()) {
      if (canCloseWalls) closeWalls();
    } else if (phase === 'corners' && corners.length >= 3) closeOutline();
    else if (phase === 'columns' && !columnTaps.length) afterColumns();
    else if (phase === 'columns' && columnShape?.ok) {
      columns.push(onFloor(columnShape.column.corners));
      columnTaps.length = 0;
      columnShape = null;
      pulse();
      updateButtons();
    } else if (phase === 'height') {
      // Skipped: no height, flat or sloping.
      clearHeight();
      setPhase('openings');
    } else if (phase === 'openings' && !openingStart) finish({ action: 'done', trace: traced(true) });
  });

  undoButton.addEventListener('click', () => {
    if (realigning) realigning.picks.pop();
    else if (byWalls() && wallPoint) wallPoint = null;
    else if (byWalls()) tracedWalls = wallHistory.pop() ?? tracedWalls;
    else if (phase === 'corners' && firstSight) firstSight = null;
    else if (phase === 'corners' && wallPicks.length) wallPicks.pop();
    else if (phase === 'corners') {
      corners.pop();
      dropAnchors(corners.length);
    } else if (phase === 'height' && cornerHeights.length) cornerHeights.pop();
    else if (phase === 'columns' && columnTaps.length) {
      columnTaps.pop();
      columnShape = columnWith(null);
    } else if (phase === 'columns' && columns.length) columns.pop();
    else if (phase === 'columns') {
      // Back to the walls: the corners they gave are taken again when the room is closed again.
      if (way === 'walls') {
        corners.length = 0;
        dropAnchors();
      }
      setPhase('corners');
    } else if (phase === 'height') setPhase('columns');
    else if (phase === 'openings') {
      if (openingStart) openingStart = null;
      else if (openings.length) openings.pop();
      else {
        clearHeight();
        setPhase(outdoor ? 'columns' : 'height');
      }
    }
    updateButtons();
  });

  realignButton.addEventListener('click', () => startRealigning(false));

  wayToggle.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-way]');
    if (!button || started()) return;
    way = button.dataset.way as typeof way;
    for (const b of wayToggle.querySelectorAll('[data-way]')) b.setAttribute('aria-checked', String(b === button));
    updateButtons();
  });

  cornerToggle.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-corner]');
    if (!button) return;
    setCornerMode(button.dataset.corner as typeof cornerMode);
    updateButtons();
  });

  function setCornerMode(mode: typeof cornerMode) {
    cornerMode = mode;
    firstSight = null;
    wallPicks.length = 0;
    for (const b of cornerToggle.querySelectorAll<HTMLElement>('[data-corner]')) {
      b.setAttribute('aria-checked', String(b.dataset.corner === mode));
    }
  }

  ceilingToggle.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ceiling]');
    if (!button) return;
    slopedCeiling = button.dataset.ceiling === 'sloped';
    cornerHeights.length = 0;
    for (const b of ceilingToggle.querySelectorAll('[data-ceiling]')) {
      b.setAttribute('aria-checked', String(b === button));
    }
    updateButtons();
  });

  roofToggle.addEventListener('click', () => {
    translucentRoof = !translucentRoof;
    roofToggle.setAttribute('aria-pressed', String(translucentRoof));
  });

  kindToggle.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-kind]');
    if (!button) return;
    openingKind = button.dataset.kind as OpeningKind;
    for (const b of kindToggle.querySelectorAll('[data-kind]')) {
      b.setAttribute('aria-checked', String(b === button));
    }
    updateButtons();
  });

  topToggle.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-top]');
    if (!button) return;
    archTop = button.dataset.top as TopShape;
    for (const b of topToggle.querySelectorAll('[data-top]')) {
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

  /**
   * Watches the tracking each frame: the turn speed, and losses, jumps and resets. With anchors,
   * the outline followed the room through them as long as the anchors are tracked again soon
   * after; without, realigning is suggested at once.
   */
  function watchTracking(now: TrackedPose | null) {
    const clock = performance.now();
    if (!now) {
      lostSince ??= clock;
      shortSince = null;
      lastTracked = null;
      turnFrom = null;
      turnDps = 0;
      return;
    }
    if (lostSince != null && clock - lostSince > PLAN.lostMs) disturbed = true;
    lostSince = null;
    if (lastTracked && trackingJumped(lastTracked, now)) disturbed = true;
    lastTracked = now;
    if (ar.resets !== seenResets) {
      seenResets = ar.resets;
      disturbed = true;
    }
    const anchors = anchorSlots.filter((s) => s.anchor);
    const tracked = anchors.filter((s) => s.anchor!.position).length;
    shortSince = enoughAnchors(anchors.length, tracked) ? null : (shortSince ?? clock);
    const hold = anchorHold(anchors.length, tracked, clock - (shortSince ?? clock));
    if (hold === 'held') {
      if ((disturbed || slipWarned) && outlineShown()) showNotice(t('plan.guide.followed'), 3000);
      if (slipWarned) {
        // The anchors were found again: the outline is back on the room.
        suspect = false;
        updateButtons();
      }
      disturbed = false;
      slipWarned = false;
    } else if (hold === 'none') {
      if (disturbed) flagLost();
      disturbed = false;
    } else if (hold === 'slipped') {
      if (!slipWarned) flagLost();
      disturbed = false;
      slipWarned = true;
    }
    if (!turnFrom) turnFrom = now;
    else if (now.time - turnFrom.time >= PLAN.turnWindowMs) {
      turnDps = turnRate(turnFrom.place, now.place, (now.time - turnFrom.time) / 1000);
      turnFrom = now;
    }
  }

  ar.onFrame = () => {
    if (!running) return;
    const now = ar.now;
    followCorners();
    watchTracking(now);
    ray = now ? worldRay(now.place, 0.5, 0.5) : null;
    const floorKnown = phase !== 'floor' && (!realigning || realigning.floorKnown);
    floorAim = ray && floorKnown ? aimOnFloor(ray, floorY) : null;
    wallAim = ray && closed() && !realigning ? aimOnWalls(ray, corners, floorY) : null;
    const slopeAiming = phase === 'height' && slopedCeiling && !realigning && !slopeTaken();
    cornerTop = slopeAiming && ray ? aimAtCornerTop(ray, corners[cornerHeights.length], floorY) : null;
    findCornersNow(floorKnown);
    snapped = null;
    const snapping = (phase === 'corners' && way === 'corners' && cornerMode === 'visible') || phase === 'columns';
    if (snapping && !realigning && floorAim?.usable) {
      const near = snapCorner(floorAim.point, foundCorners);
      if (near) snapped = [near.point[0], floorY, near.point[2]];
    }
    const sighting = phase === 'corners' && cornerMode === 'hidden' && !realigning;
    sightCorner = sighting && firstSight && ray ? cornerFromSights(firstSight, ray, floorY) : null;
    const walling = phase === 'corners' && cornerMode === 'walls' && !realigning;
    const step = wallStep();
    wallsCorner = null;
    if (walling && step.last && floorAim?.usable) {
      // The wall leading to the corner: the corner before it and one point, or two points.
      const coming: [Vec3, Vec3] = corners.length ? [corners.at(-1)!, wallPicks[0]] : [wallPicks[0], wallPicks[1]];
      wallsCorner = cornerFromWalls(coming, [wallPicks.at(-1)!, floorAim.point], floorY);
    }
    const near = sameWallPoint();
    const tooClose =
      walling && !step.last && !!near && !!floorAim?.usable && flatDistance(near, floorAim.point) < PLAN.minWallSpanM;
    const cornerPoint = pendingCorner();
    const action = phase === 'corners' && !realigning && cornerPoint ? cornerAction(corners, cornerPoint) : null;
    const guide = planGuide({
      phase: realigning && !realigning.floorKnown ? 'floor' : phase,
      tracking: !!now,
      corners: corners.length,
      aim: floorAim,
      action,
      heightM: wallAim?.heightM ?? null,
      cornerTop: slopeAiming ? { aim: cornerTop } : null,
      opening: wallAim ? openingAction(openingStart, wallAim, corners, openingStyle(), openings.length) : null,
      style: openingStyle(),
      turnDps,
      sight: !sighting ? null : firstSight && sightCorner ? { step: 'second', corner: sightCorner } : { step: 'first' },
      walls: walling ? { step, tooClose, corner: wallsCorner } : null,
      realign: realigning ? (realigning.picks.length === 0 ? 0 : 1) : null,
      found: !!snapped,
      column:
        phase === 'columns'
          ? {
              taps: columnTaps.length,
              shape: columnShape,
              full: columns.length >= COLUMNS.maxColumns,
            }
          : null,
    });
    // Wall by wall, the step comes from the walls (`wallTraceStep`), but for the warnings that stop the taps.
    const stopped = guide.message === 'plan.guide.tracking' || guide.message === 'plan.guide.slower';
    wallsStep = null;
    if (byWalls() && !realigning) {
      const state = !floorAim ? 'up' : floorAim.usable ? 'ok' : floorAim.reason;
      const point: Vec2 | null = floorAim?.point ? [floorAim.point[0], floorAim.point[2]] : null;
      wallsStep = wallTraceStep(tracedWalls, wallPoint, { state, point });
    }
    canTap = (wallsStep ? wallsStep.canMark && !stopped : guide.canTap) && !!ray;
    const wallsClose = !!wallsStep?.canClose && !stopped;
    if (closes !== guide.closes || canCloseWalls !== wallsClose) {
      closes = wallsStep ? false : guide.closes;
      canCloseWalls = wallsClose;
      updateButtons();
    }
    mainButton.disabled = !canTap;
    aimEl.classList.toggle('ready', canTap);
    if (notice && performance.now() > notice.until) notice = null;
    // A notice gives way to the warnings that stop the taps (tracking lost, turning too fast).
    const text =
      notice && !stopped
        ? notice.text
        : wallsStep && !stopped
          ? t(wallsStep.message, wallsStep.values)
          : t(guide.message);
    if (text !== shownMessage) {
      shownMessage = text;
      msg.textContent = text;
    }
    readout.textContent = readoutText();
    draw();
    drawMiniPlan();
  };

  /**
   * Keeps the surfaces this frame hit while corners are traced, and now and then finds the walls
   * and corners in them again.
   */
  function findCornersNow(floorKnown: boolean) {
    if ((phase !== 'corners' && phase !== 'columns') || !floorKnown) return;
    wallHits.add(ar.surfaceHits, floorY);
    const clock = performance.now();
    if (clock - foundAt < FIND_CORNERS_MS || wallHits.size === foundFrom) return;
    foundAt = clock;
    foundFrom = wallHits.size;
    foundCorners = findCorners(findWalls(wallHits.points(), floorY), floorY);
  }

  /** The live value under the aim: the wall being drawn, the height, or the door or window's size. */
  function readoutText(): string {
    const cm = (m: number) => Math.round(m * 100);
    if (realigning) return '';
    if (byWalls()) {
      const aim = floorAim?.usable ? floorAim.point : null;
      return wallPoint && aim
        ? t('plan.readout', { cm: cm(Math.hypot(aim[0] - wallPoint[0], aim[2] - wallPoint[1])) })
        : '';
    }
    const point = pendingCorner();
    if (phase === 'corners' && point && corners.length) {
      return t('plan.readout', { cm: cm(flatDistance(corners.at(-1)!, point)) });
    }
    if (phase === 'columns') {
      const aim = columnAim();
      const shape = columnTaps.length < 3 && aim ? columnWith(aim) : columnShape;
      if (!shape?.ok) return '';
      const [a, b] = columnSides(shape.column);
      return t('plan.columnSize', { a: cm(a), b: cm(b) });
    }
    if (phase === 'height' && slopedCeiling) return cornerTop ? t('plan.readout', { cm: cm(cornerTop.heightM) }) : '';
    if (phase === 'height' && wallAim) return t('plan.readout', { cm: cm(wallAim.heightM) });
    const o = phase === 'openings' && wallAim && openingStart ? pendingOpening(openingStart, wallAim) : null;
    if (o) return t('plan.readoutSize', { width: cm(o.toM - o.fromM), height: cm(o.topM - o.bottomM) });
    return '';
  }

  function draw() {
    const ratio = devicePixelRatio || 1;
    const [w, h] = [canvas.clientWidth * ratio, canvas.clientHeight * ratio];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    const g = canvas.getContext('2d')!;
    g.clearRect(0, 0, w, h);
    const place = ar.now?.place;
    // An outline from an earlier session lines up with nothing until it is realigned.
    if (!place || phase === 'floor' || realigning?.resumed) return;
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
    // The ceiling over each corner: one height, or a sloping ceiling's heights as they are taken.
    const topOf = (i: number) => (slopedCeiling ? (cornerHeights[i] ?? null) : heightM);
    const ceilingLine = 'rgba(255,255,255,0.7)';
    corners.forEach((c, i) => {
      const j = (i + 1) % corners.length;
      const next = corners[i + 1] ?? (closed() ? corners[0] : null);
      if (next) line(c, next, accent, 4);
      const [top, nextTop] = [topOf(i), topOf(j)];
      if (top != null) line(c, up(c, top), ceilingLine, 2);
      if (next && top != null && nextTop != null) line(up(c, top), up(next, nextTop), ceilingLine, 2);
    });
    if (phase === 'height' && slopedCeiling && !slopeTaken()) {
      // The corner whose top is aimed at now: its vertical edge, up to a high ceiling.
      const c = corners[cornerHeights.length];
      line(c, up(c, PLAN.maxHeightM / 2), accent, 3, [8, 6]);
    }
    if (byWalls() && !realigning) {
      // The walls marked: each between its corners (red while too short a stretch is marked), its
      // points as posts, and the first point of the wall being marked joined to the aim.
      const shape = wallTraceShape(tracedWalls);
      const floor = (p: Vec2): Vec3 => [p[0], floorY, p[1]];
      wallSegments(tracedWalls, shape).forEach(([a, b], i) => {
        const short = shape.shortWalls.some((s) => s.wall === i);
        line(floor(a), floor(b), short ? '#ff6b6b' : '#48bb78', 4);
      });
      for (const c of [...shape.corners, shape.closing]) if (c) line(floor(c), up(floor(c), 0.4), accent, 4);
      for (const wall of tracedWalls) for (const p of wall.points) line(floor(p), up(floor(p), 0.2), '#fff', 3);
      if (wallPoint) {
        line(floor(wallPoint), up(floor(wallPoint), 0.3), accent, 4);
        if (floorAim?.usable) line(floor(wallPoint), floorAim.point, '#fff', 3, [8, 6]);
      }
    }
    if (phase === 'corners' && way === 'corners' && !realigning) {
      // Corners found from the walls and not taken yet: a short post each, the one aimed at brighter.
      for (const c of foundCorners) {
        const p: Vec3 = [c.point[0], floorY, c.point[2]];
        if (corners.some((k) => flatDistance(k, p) < PLAN.minCornerGapM)) continue;
        const on = !!snapped && flatDistance(snapped, p) < 1e-6;
        line(p, up(p, on ? 0.5 : 0.3), on ? accent : 'rgba(255,255,255,0.75)', on ? 5 : 3);
      }
    }
    const next = pendingCorner();
    if (phase === 'corners' && !realigning && next && corners.length) line(corners.at(-1)!, next, '#fff', 3, [8, 6]);
    if (phase === 'corners' && cornerMode === 'walls' && !realigning) {
      // Each wall's line on the floor as its points come in, run on past them towards the corner.
      const run = (a: Vec3, b: Vec3) => {
        const d = flatDistance(a, b) || 1;
        const k = PLAN.maxReachM / d;
        line(
          [b[0] - (b[0] - a[0]) * k, floorY, b[2] - (b[2] - a[2]) * k],
          [a[0] + (b[0] - a[0]) * k, floorY, a[2] + (b[2] - a[2]) * k],
          '#fff',
          2,
          [4, 6],
        );
      };
      const aim = floorAim?.usable ? floorAim.point : null;
      const coming = corners.length ? [corners.at(-1)!, ...wallPicks.slice(0, 1)] : wallPicks.slice(0, 2);
      const nextWall = wallPicks.slice(corners.length ? 1 : 2);
      const step = wallStep();
      if (coming.length === 2) run(coming[0], coming[1]);
      else if (coming.length === 1 && aim && step.wall === 'coming') run(coming[0], aim);
      if (nextWall.length === 1 && aim) run(nextWall[0], aim);
      for (const p of wallPicks) line(p, [p[0], p[1] + 0.3, p[2]], accent, 4);
    }
    if (phase === 'corners' && firstSight) {
      // The first sight, on the floor: the hidden corner is somewhere along it.
      const [o, d] = [firstSight.origin, firstSight.direction];
      const n = Math.hypot(d[0], d[2]) || 1;
      const reach = PLAN.maxReachM;
      line([o[0], floorY, o[2]], [o[0] + (d[0] / n) * reach, floorY, o[2] + (d[2] / n) * reach], '#fff', 2, [4, 6]);
    }
    // Columns: each footprint on the floor; the one being marked dashed, as the aim would make it.
    const footprint = (points: readonly Vec3[], color: string, width: number, dash: number[] = []) =>
      points.forEach((p, i) => line(p, points[(i + 1) % points.length], color, width, dash));
    for (const column of columns) {
      footprint(column, accent, 4);
      for (const p of column) line(p, up(p, 0.4), accent, 3);
    }
    if (phase === 'columns' && !realigning) {
      for (const p of columnTaps) line(p, up(p, 0.4), '#fff', 4);
      const aim = columnAim();
      const pending = columnTaps.length < 3 && aim ? columnWith(aim) : columnShape;
      if (pending?.ok) footprint(onFloor(pending.column.corners), '#fff', 3, [8, 6]);
    }
    // Each opening's outline, a closed loop: a round top's curve is a run of short lines.
    const outline = (o: Opening, color: string) => {
      const q = openingOutline(corners, floorY, o);
      q.forEach((p, i) => line(p, q[(i + 1) % q.length], color, 3));
    };
    const colors = { door: '#9ae6b4', window: '#63b3ed', arch: '#f6ad55' };
    for (const o of openings) outline(o, colors[o.kind]);
    const pending = phase === 'openings' && openingStart && wallAim ? pendingOpening(openingStart, wallAim) : null;
    if (pending) outline(pending, '#fff');
    g.setLineDash([]);
  }

  /**
   * The room from above, top right: wall by wall, the walls marked (numbered as the steps name
   * them, red while too short) and their corners; corner by corner, the outline so far; and the
   * phone. Hidden until there is something to show.
   */
  function drawMiniPlan() {
    const place = ar.now?.place;
    const shape = byWalls() ? wallTraceShape(tracedWalls) : null;
    const segments = shape ? wallSegments(tracedWalls, shape) : [];
    const outline = shape ? [] : corners.map((c): Vec2 => [c[0], c[2]]);
    const show = phase !== 'floor' && !realigning && (segments.length > 0 || outline.length > 1 || !!wallPoint);
    miniPlan.hidden = !show;
    if (!show) return;
    const ratio = devicePixelRatio || 1;
    const [w, h] = [Math.round(miniPlan.clientWidth * ratio), Math.round(miniPlan.clientHeight * ratio)];
    if (!w || !h) return;
    if (miniPlan.width !== w || miniPlan.height !== h) [miniPlan.width, miniPlan.height] = [w, h];
    const g = miniPlan.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, w, h);
    const phone: Vec2 | null = place ? [place.view[12], place.view[14]] : null;
    const points = [...segments.flat(), ...outline, ...(wallPoint ? [wallPoint] : []), ...(phone ? [phone] : [])];
    const xs = points.map((p) => p[0]);
    const zs = points.map((p) => p[1]);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const pad = 14 * ratio;
    const scale = Math.min((w - 2 * pad) / Math.max(x1 - x0, 2), (h - 2 * pad) / Math.max(z1 - z0, 2));
    const at = (p: Vec2): [number, number] => [
      w / 2 + (p[0] - (x0 + x1) / 2) * scale,
      h / 2 + (p[1] - (z0 + z1) / 2) * scale,
    ];
    g.lineWidth = 2 * ratio;
    g.font = `${11 * ratio}px sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    segments.forEach(([a, b], i) => {
      const color = shape!.shortWalls.some((s) => s.wall === i) ? '#ff6b6b' : '#48bb78';
      g.strokeStyle = color;
      g.beginPath();
      g.moveTo(...at(a));
      g.lineTo(...at(b));
      g.stroke();
      // The wall's number, on the room's side.
      const n = shape!.lines[i].normal;
      const [mx, my] = at([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      g.fillStyle = color;
      g.fillText(String(i + 1), mx + n[0] * 9 * ratio, my + n[1] * 9 * ratio);
    });
    if (outline.length > 1) {
      g.strokeStyle = '#ffb020';
      g.beginPath();
      outline.forEach((p, i) => (i ? g.lineTo(...at(p)) : g.moveTo(...at(p))));
      if (closed()) g.closePath();
      g.stroke();
    }
    const dot = (p: Vec2, color: string, r: number) => {
      g.fillStyle = color;
      g.beginPath();
      g.arc(...at(p), r * ratio, 0, 2 * Math.PI);
      g.fill();
    };
    for (const c of shape ? [...shape.corners, shape.closing] : []) if (c) dot(c, '#ffb020', 3);
    if (wallPoint) dot(wallPoint, '#ffb020', 3);
    if (phone) dot(phone, '#fff', 4);
  }

  // Look for the floor until it is found; then go on from an unclosed outline, if one was left.
  ar.trackSurfaces();
  setPhase('floor');
  searchFloor(
    () => phase === 'floor',
    (y) => {
      floorY = y;
      pulse();
      setPhase('corners');
      if (draft && draft.corners.length >= 2) {
        corners.push(...draft.corners);
        startRealigning(true);
        showNotice(t('plan.resumed', { count: corners.length }), 5000);
      }
    },
  );
  return outcome;
}

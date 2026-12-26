import { ArSession } from '../ar-session';
import { getProject, getRoom, listRooms, saveProject, saveRoom, uid } from '../db';
import {
  doorsAgree,
  doorwaysOf,
  floorFacts,
  joinFloor,
  MAX_OUTER_WALL_M,
  outerThickness,
  outerWalls,
  placeByDoor,
  placedPlan,
  startFloor,
  wallsBetween,
  type Doorway,
  type FloorSpace,
  type PlacedRoom,
} from '../floor-join';
import { parsePlan, PLAN, type FloorPlan, type Placement } from '../floor-plan';
import { planFileName, plansDxf, plansSvg } from '../plan-export';
import { getLocale, t } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { askText, frame, icons, openSheet, toast, topBar, withBusy } from '../ui';
import { projectName } from './common';
import { save } from './plan';

/**
 * The plan of one floor of a project: its rooms traced in one AR walk or placed by a door they
 * share (`floor-join.ts`), drawn together with their names, the floor's sizes, the rooms left
 * out, and downloads as SVG and DXF. Every size from the trace is ESTIMATED; a wall thickness the
 * user tapes at a door is MEASURED. Device code, kept thin.
 */

export async function showFloor(app: HTMLElement, projectId: string, floor: string) {
  const project = await getProject(projectId);
  if (!project) {
    location.hash = href({ name: 'projects' });
    return;
  }
  const spaces: FloorSpace[] = (await listRooms(projectId))
    .filter((room) => room.floor.trim() === floor.trim())
    .map((room) => ({ id: room.id, name: room.name, plan: parsePlan(room.plan) ?? undefined }));
  const joined = joinFloor(spaces);
  const facts = floorFacts(joined.rooms);
  const back = { href: href({ name: 'project', id: projectId }), label: projectName(project) };
  const area = facts.areaM2.toLocaleString(getLocale(), { maximumFractionDigits: 2 });
  const parts = joined.rooms.map((room) => ({ plan: room.plan, label: room.name }));
  const walls = wallsBetween(joined.rooms);
  const outerM = outerThickness(project.outerWallM, floor);
  const outer = outerM ? outerWalls(joined.rooms, outerM) : null;
  const solid = [...walls.flatMap((wall) => wall.pieces), ...(outer?.pieces ?? [])];
  const redraw = () => showFloor(app, projectId, floor);

  const plan = joined.rooms.length
    ? `<figure class="plan-figure">${plansSvg(parts, { unit: t('measures.unit'), solid })}</figure>
      ${
        facts.overlapping.length
          ? `<ul class="warnings">${facts.overlapping
              .map(([a, b]) => `<li>${escapeHtml(t('floor.overlap', { a, b }))}</li>`)
              .join('')}</ul>`
          : ''
      }
      <p class="muted small">${t('plan.estimatedNote')}</p>
      <section class="group">
        <h2 class="section-label">${t('floor.sizes')}</h2>
        <div class="card"><dl class="plan-rows">
          <dt>${t('floor.rooms')}</dt><dd>${t('floor.roomsValue', { n: facts.rooms })}</dd>
          <dt>${t('floor.area')}</dt><dd>${estimated(t('plan.areaValue', { value: area }))}</dd>
          <dt>${t('floor.extent')}</dt><dd>${estimated(t('floor.extentValue', { a: facts.lengthCm, b: facts.widthCm }))}</dd>
        </dl></div>
      </section>
      <section class="group">
        <h2 class="section-label">${t('floor.rooms')}</h2>
        ${joined.rooms.map(roomRow).join('')}
      </section>
      ${
        walls.length
          ? `<section class="group">
        <h2 class="section-label">${t('floor.innerWalls')}</h2>
        <p class="muted small">${t('floor.innerWallsHint')}</p>
        <div class="card"><dl class="plan-rows">${walls
          .map((wall) => {
            const cm = t('floor.thicknessValue', { cm: Math.round(wall.thicknessM * 100) });
            const chip = wall.taped
              ? `<span class="chip chip-measured">${t('chip.measured')} · ${cm}</span>`
              : estimated(cm);
            return `<dt>${escapeHtml(t('floor.innerWall', { a: wall.names[0], b: wall.names[1] }))}</dt><dd>${chip}</dd>`;
          })
          .join('')}</dl></div>
      </section>`
          : ''
      }
      <section class="group">
        <h2 class="section-label">${t('floor.outerWalls')}</h2>
        <p class="muted small">${t('floor.outerWallsHint')}</p>
        <div class="card"><dl class="plan-rows">
          <dt>${t('floor.outerThickness')}</dt><dd>${
            outer
              ? `<span class="chip chip-measured">${t('chip.measured')} · ${t('floor.thicknessValue', { cm: Math.round(outer.thicknessM * 100) })}</span>`
              : `<span class="chip chip-pending">${t('chip.pending')} · ${t('floor.wallThickness')}</span>`
          }</dd>
          ${outer ? `<dt>${t('floor.outerLength')}</dt><dd>${estimated(t('floor.metersValue', { m: outer.lengthM.toLocaleString(getLocale(), { maximumFractionDigits: 1 }) }))}</dd>` : ''}
        </dl></div>
        <button class="chip-button" data-act="outer">${t(outer ? 'floor.outerChange' : 'floor.outerTape')}</button>
      </section>
      <div class="actions-row">
        <button class="primary" data-act="svg">${icons.download()} ${t('plan.downloadSvg')}</button>
        <button class="secondary" data-act="dxf">${icons.download()} ${t('plan.downloadDxf')}</button>
      </div>`
    : `<div class="card"><p>${t('floor.none')}</p></div>`;
  const left = joined.left.length
    ? `<section class="group">
        <h2 class="section-label">${t('floor.left')}</h2>
        <p class="muted small">${t('floor.leftHint')}</p>
        ${joined.left.map((space) => leftRow(space, spaces, joined.rooms.length > 0)).join('')}
      </section>`
    : '';

  app.innerHTML = frame(
    'projects',
    `${topBar({ back })}
    <header class="page-head inline"><h1>${escapeHtml(t('floor.title', { floor }))}</h1></header>
    <main class="content">
      ${plan}
      ${left}
      <div data-role="draw"></div>
    </main>`,
  );

  const fileName = (extension: 'svg' | 'dxf') =>
    planFileName(`${projectName(project)} ${t('project.floor', { floor })}`, extension);
  app.querySelector('[data-act=svg]')?.addEventListener('click', () => {
    const caption = [
      `${projectName(project)} · ${t('project.floor', { floor })}`,
      t('floor.caption', {
        rooms: facts.rooms,
        area,
        date: new Date(Math.max(...joined.rooms.map((r) => r.plan.createdAt))).toLocaleDateString(getLocale()),
      }),
    ];
    save(
      new Blob([plansSvg(parts, { unit: t('measures.unit'), caption, solid })], { type: 'image/svg+xml' }),
      fileName('svg'),
    );
  });
  app.querySelector('[data-act=dxf]')?.addEventListener('click', () => {
    save(new Blob([plansDxf(parts, solid)], { type: 'application/dxf' }), fileName('dxf'));
  });

  app.querySelector<HTMLButtonElement>('[data-act=outer]')?.addEventListener('click', async (e) => {
    const button = e.currentTarget as HTMLButtonElement;
    const raw = await askText(
      t('floor.outerAsk'),
      t('floor.outerAskLabel'),
      outerM ? String(Math.round(outerM * 1000) / 10) : '',
    );
    if (raw === null) return;
    const cm = raw ? Number(raw.replace(',', '.')) : null;
    if (cm !== null && !(cm >= 1 && cm <= MAX_OUTER_WALL_M * 100)) {
      toast(t('join.badThickness'));
      return;
    }
    const others = Object.entries(project.outerWallM ?? {}).filter(([name]) => name !== floor.trim());
    const outerWallM = Object.fromEntries(
      cm === null ? others : [...others, [floor.trim(), Math.round(cm * 10) / 1000]],
    );
    await withBusy(button, t('common.saving'), () => saveProject({ ...project, outerWallM }));
    void redraw();
  });
  app.querySelectorAll<HTMLButtonElement>('[data-take-out]').forEach((button) =>
    button.addEventListener('click', async () => {
      const room = joined.rooms.find((r) => r.id === button.dataset.takeOut)!;
      if (!confirm(t('floor.confirmTakeOut', { name: room.name }))) return;
      await withBusy(button, t('common.saving'), () => setPlacement(room.id, null));
      void redraw();
    }),
  );
  app.querySelectorAll<HTMLButtonElement>('[data-start]').forEach((button) =>
    button.addEventListener('click', async () => {
      await withBusy(button, t('common.saving'), () => setPlacement(button.dataset.start!, startFloor(uid())));
      void redraw();
    }),
  );
  app.querySelectorAll<HTMLButtonElement>('[data-place]').forEach((button) =>
    button.addEventListener('click', () => {
      const space = spaces.find((s) => s.id === button.dataset.place)!;
      openPlaceSheet({ id: space.id, name: space.name, plan: space.plan! }, joined.rooms, joined.walk!, redraw);
    }),
  );

  void ArSession.supported().then((supported) => {
    const draw = $(app, '[data-role=draw]');
    const link = href({ name: 'drawFloor', id: projectId, floor });
    // Walking the whole floor in one go makes its rooms; tracing draws their plans.
    const walk = href({ name: 'walkFloor', id: projectId, floor });
    draw.innerHTML = supported
      ? `<a class="primary" href="${walk}">${t('floor.walk')}</a>
         <a class="link-button" href="${link}">${t(joined.rooms.length ? 'floor.redraw' : 'floor.draw')}</a>`
      : `<p class="muted">${t('floor.needsAr')}</p>`;
  });
}

const estimated = (text: string) => `<span class="chip chip-estimated">${t('chip.estimated')} · ${text}</span>`;

/** A room in the plan: how it got there (and the wall the user taped at its door), and taking it out. */
function roomRow(room: PlacedRoom) {
  const how = room.byDoor
    ? `${t('floor.byDoor')} ${
        room.byDoor.thicknessM
          ? `<span class="chip chip-measured">${t('chip.measured')} · ${t('floor.wallValue', { cm: Math.round(room.byDoor.thicknessM * 100) })}</span>`
          : `<span class="chip chip-pending">${t('chip.pending')} · ${t('floor.wallThickness')}</span>`
      }`
    : t(room.start ? 'floor.startRoom' : 'floor.inWalk');
  return `<div class="card row-card">
      <a class="grow" href="${href({ name: 'plan', id: room.id })}"><strong>${escapeHtml(room.name)}</strong><span class="muted small">${how}</span></a>
      <button class="ghost small" data-take-out="${escapeHtml(room.id)}">${t('floor.takeOut')}</button>
    </div>`;
}

/** A space left out: why, and what would bring it in (start the floor with it, or place it by a door). */
function leftRow(space: { id: string; name: string; hasPlan: boolean }, spaces: FloorSpace[], floorHasRooms: boolean) {
  const link = `<a class="grow" href="${href({ name: 'space', id: space.id })}"><strong>${escapeHtml(space.name)}</strong><span class="muted small">${t(space.hasPlan ? 'floor.left.alone' : 'floor.left.noPlan')}</span></a>`;
  const plan = spaces.find((s) => s.id === space.id)?.plan;
  let action = '';
  if (plan && !floorHasRooms) {
    action = `<button class="secondary" data-start="${escapeHtml(space.id)}">${t('floor.startHere')}</button>`;
  } else if (plan && doorwaysOf(plan).length) {
    action = `<button class="secondary" data-place="${escapeHtml(space.id)}">${t('floor.placeByDoor')}</button>`;
  } else if (plan) {
    action = `<p class="muted small">${t('floor.noDoorways')}</p>`;
  }
  return `<div class="card left-card"><div class="row-card">${link}${icons.chevron()}</div>${action}</div>`;
}

/** Keeps or clears a room's place on its floor; its own plan is not touched. */
async function setPlacement(id: string, placement: Placement | null) {
  const room = await getRoom(id);
  if (!room?.plan) return;
  const plan: FloorPlan = { ...room.plan };
  if (placement) plan.placement = placement;
  else delete plan.placement;
  room.plan = plan;
  await saveRoom(room);
}

const doorwayLabel = (d: Doorway, all: Doorway[]) =>
  t(d.kind === 'door' ? 'join.door' : 'join.arch', {
    n: all.filter((o) => o.kind === d.kind && o.index <= d.index).length,
    cm: Math.round(d.widthM * 100),
    wall: d.wall + 1,
  });

/**
 * The sheet to place a room by a door: which of its doorways, which doorway on the floor it is,
 * and the wall's thickness there if taped. The floor is drawn with the room where it would go,
 * with a warning when the two doorways differ in width or the room would overlap another.
 */
function openPlaceSheet(
  room: { id: string; name: string; plan: FloorPlan },
  placed: PlacedRoom[],
  walk: string,
  done: () => void,
) {
  const mine = doorwaysOf(room.plan);
  const theirs = placed.flatMap((anchor) => {
    const all = doorwaysOf(anchor.plan);
    return all.map((d) => ({
      anchor,
      doorway: d,
      label: t('join.in', { room: anchor.name, doorway: doorwayLabel(d, all) }),
    }));
  });
  // Start on the doorway on the floor closest in width to the room's first one.
  const closest = theirs.reduce(
    (best, o, i) =>
      Math.abs(o.doorway.widthM - mine[0].widthM) < Math.abs(theirs[best].doorway.widthM - mine[0].widthM) ? i : best,
    0,
  );
  const radios = (name: string, labels: string[], checked: number) =>
    labels
      .map(
        (label, i) => `<label class="kind-option">
          <input type="radio" name="${name}" value="${i}" ${i === checked ? 'checked' : ''}>
          <span><strong>${escapeHtml(label)}</strong></span>
        </label>`,
      )
      .join('');
  const { sheet, close } = openSheet(
    `<form class="sheet-form" novalidate>
      <h2>${escapeHtml(t('join.title', { name: room.name }))}</h2>
      <fieldset class="kinds"><legend>${escapeHtml(t('join.mine', { name: room.name }))}</legend>${radios(
        'mine',
        mine.map((d) => doorwayLabel(d, mine)),
        0,
      )}</fieldset>
      <fieldset class="kinds"><legend>${t('join.theirs')}</legend>${radios(
        'theirs',
        theirs.map((o) => o.label),
        closest,
      )}</fieldset>
      <label class="field">${t('join.thickness')}<input name="thickness" inputmode="decimal" maxlength="5"></label>
      <p class="muted small">${t('join.thicknessHint')}</p>
      <figure class="plan-figure" data-role="preview"></figure>
      <ul class="warnings" data-role="warnings" hidden></ul>
      <div class="actions">
        <button class="primary">${t('join.place')}</button>
        <button type="button" class="ghost" data-act="cancel">${t('common.cancel')}</button>
      </div>
    </form>`,
    t('join.title', { name: room.name }),
  );
  const form = sheet.querySelector('form')!;

  /** The placement the form describes, or a message saying what is wrong with it. */
  const read = (): { placement: Placement; warnings: string[] } | { error: string } => {
    const data = new FormData(form);
    const here = mine[Number(data.get('mine'))];
    const there = theirs[Number(data.get('theirs'))];
    const raw = String(data.get('thickness') ?? '')
      .trim()
      .replace(',', '.');
    const cm = raw ? Number(raw) : undefined;
    if (cm !== undefined && !(cm >= 1 && cm <= PLAN.maxWallThicknessM * 100)) return { error: t('join.badThickness') };
    const thicknessM = cm === undefined ? undefined : Math.round(cm * 10) / 1000;
    const placement = placeByDoor(there.anchor, there.doorway.index, room.plan, here.index, walk, thicknessM)!;
    const warnings: string[] = [];
    if (!doorsAgree(here, there.doorway)) {
      warnings.push(
        t('join.widthMiss', { a: Math.round(here.widthM * 100), b: Math.round(there.doorway.widthM * 100) }),
      );
    }
    const moved = { id: room.id, name: room.name, plan: placedPlan({ ...room.plan, placement }) };
    for (const [a, b] of floorFacts([...placed, moved]).overlapping) {
      if (a === room.name || b === room.name)
        warnings.push(t('join.overlap', { a: room.name, b: a === room.name ? b : a }));
    }
    return { placement, warnings };
  };

  const preview = () => {
    const result = read();
    const list = $(sheet, '[data-role=warnings]');
    const messages = 'error' in result ? [result.error] : result.warnings;
    list.hidden = !messages.length;
    list.innerHTML = messages.map((m) => `<li>${escapeHtml(m)}</li>`).join('');
    if ('error' in result) return;
    const moved: PlacedRoom = {
      id: room.id,
      name: room.name,
      plan: placedPlan({ ...room.plan, placement: result.placement }),
      byDoor: result.placement.byDoor,
    };
    const all = [...placed, moved];
    const solid = wallsBetween(all).flatMap((wall) => wall.pieces);
    $(sheet, '[data-role=preview]').innerHTML = plansSvg(
      all.map((r) => ({ plan: r.plan, label: r.name })),
      { unit: t('measures.unit'), solid },
    );
  };
  form.addEventListener('input', preview);
  preview();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const result = read();
    if ('error' in result) return toast(result.error, true);
    await withBusy(form.querySelector<HTMLButtonElement>('button.primary')!, t('common.saving'), () =>
      setPlacement(room.id, result.placement),
    );
    close();
    done();
  });
}

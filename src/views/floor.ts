import { ArSession } from '../ar-session';
import { getProject, listRooms } from '../db';
import { floorFacts, joinFloor } from '../floor-join';
import { parsePlan } from '../floor-plan';
import { planFileName, plansDxf, plansSvg } from '../plan-export';
import { getLocale, t } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { frame, icons, topBar } from '../ui';
import { projectName } from './common';
import { save } from './plan';

/**
 * The plan of one floor of a project: its rooms traced in one AR walk (`floor-join.ts`), drawn
 * together with their names, the floor's sizes, the rooms left out, and downloads as SVG and
 * DXF. Every size is ESTIMATED. Device code, kept thin.
 */

export async function showFloor(app: HTMLElement, projectId: string, floor: string) {
  const project = await getProject(projectId);
  if (!project) {
    location.hash = href({ name: 'projects' });
    return;
  }
  const spaces = (await listRooms(projectId))
    .filter((room) => room.floor.trim() === floor.trim())
    .map((room) => ({ id: room.id, name: room.name, plan: parsePlan(room.plan) ?? undefined }));
  const joined = joinFloor(spaces);
  const facts = floorFacts(joined.rooms);
  const back = { href: href({ name: 'project', id: projectId }), label: projectName(project) };
  const estimated = (text: string) => `<span class="chip chip-estimated">${t('chip.estimated')} · ${text}</span>`;
  const area = facts.areaM2.toLocaleString(getLocale(), { maximumFractionDigits: 2 });
  const parts = joined.rooms.map((room) => ({ plan: room.plan, label: room.name }));

  const plan = joined.rooms.length
    ? `<figure class="plan-figure">${plansSvg(parts, { unit: t('measures.unit') })}</figure>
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
        ${joined.rooms
          .map(
            (room) => `<a class="card row-card" href="${href({ name: 'plan', id: room.id })}">
              <span class="grow"><strong>${escapeHtml(room.name)}</strong></span>${icons.chevron()}</a>`,
          )
          .join('')}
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
        ${joined.left
          .map(
            (space) => `<a class="card row-card" href="${href({ name: 'space', id: space.id })}">
              <span class="grow"><strong>${escapeHtml(space.name)}</strong><span class="muted small">${t(space.hasPlan ? 'floor.left.alone' : 'floor.left.noPlan')}</span></span>${icons.chevron()}</a>`,
          )
          .join('')}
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
      new Blob([plansSvg(parts, { unit: t('measures.unit'), caption })], { type: 'image/svg+xml' }),
      fileName('svg'),
    );
  });
  app.querySelector('[data-act=dxf]')?.addEventListener('click', () => {
    save(new Blob([plansDxf(parts)], { type: 'application/dxf' }), fileName('dxf'));
  });
  void ArSession.supported().then((supported) => {
    const draw = $(app, '[data-role=draw]');
    const link = href({ name: 'drawFloor', id: projectId, floor });
    draw.innerHTML = supported
      ? `<a class="${joined.rooms.length ? 'link-button' : 'primary'}" href="${link}">${t(joined.rooms.length ? 'floor.redraw' : 'floor.draw')}</a>`
      : `<p class="muted">${t('floor.needsAr')}</p>`;
  });
}

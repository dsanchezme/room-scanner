import { getRoom, saveRoom, type Room } from '../db';
import { ArSession } from '../ar-session';
import { parsePlan, planFacts, type FloorPlan, type OpeningKind } from '../floor-plan';
import { planDxf, planFileName, planSvg } from '../plan-export';
import { getLocale, t, tn } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { bindMenu, dimensionChip, frame, icons, loadingLine, toast, topBar } from '../ui';
import { tabOfCapture } from './common';

/**
 * A space's floor plan drawn with AR (`floor-plan.ts`): the drawing, its sizes, its doors and
 * windows, and downloads as SVG and DXF. Every size here is ESTIMATED; where the user taped a
 * length, width or height, that MEASURED value is shown instead, with the plan's beside it.
 */

export async function showPlan(app: HTMLElement, id: string) {
  const room = await getRoom(id);
  if (!room) {
    location.hash = href({ name: 'projects' });
    return;
  }
  const plan = parsePlan(room.plan);
  const back = { href: href({ name: 'space', id }), label: room.name };
  if (!plan) {
    app.innerHTML = frame(
      tabOfCapture(room),
      `${topBar({ back })}
      <header class="page-head"><h1>${t('plan.title')}</h1></header>
      <main class="content"><div class="card" data-role="draw">${loadingLine(t('plan.checkingAr'), 'muted')}</div></main>`,
    );
    void showDrawCard($(app, '[data-role=draw]'), room);
    return;
  }

  const facts = planFacts(plan);
  const taped = (key: 'length' | 'width' | 'height') => room.measures.find((m) => m.key === key)?.valueCm ?? null;
  const area = facts.areaM2.toLocaleString(getLocale(), { maximumFractionDigits: 2 });
  const size = (key: 'length' | 'width' | 'height', planCm: number | null) => {
    const tape = taped(key);
    const chip =
      tape != null
        ? dimensionChip({ valueCm: tape, status: 'MEASURED' })
        : dimensionChip({ valueCm: planCm, status: planCm == null ? 'PENDING' : 'ESTIMATED' });
    const fromPlan =
      tape != null && planCm != null ? `<span class="muted small">${t('plan.fromPlan', { cm: planCm })}</span>` : '';
    return `<dt>${t(`dims.${key}`)}</dt><dd>${chip}${fromPlan}</dd>`;
  };
  const estimated = (text: string) => `<span class="chip chip-estimated">${t('chip.estimated')} · ${text}</span>`;
  const openingsOn = (wall: number) => plan.openings.filter((o) => o.wall === wall);

  app.innerHTML = frame(
    tabOfCapture(room),
    `${topBar({ back, menu: true })}
    <header class="page-head inline"><h1>${t('plan.title')}</h1><span class="muted">${escapeHtml(room.name)}</span></header>
    <main class="content">
      <figure class="plan-figure">${planSvg(plan, { unit: t('measures.unit') })}</figure>
      ${facts.crossed ? `<ul class="warnings"><li>${t('plan.crossed')}</li></ul>` : ''}
      <p class="muted small">${t('plan.estimatedNote')}</p>
      <section class="group">
        <h2 class="section-label">${t('plan.sizes')}</h2>
        <div class="card"><dl class="plan-rows">
          ${size('length', facts.lengthCm)}
          ${size('width', facts.widthCm)}
          ${size('height', facts.heightCm)}
          ${
            facts.heightRangeCm
              ? `<dt>${t('plan.ceilingSloped')}</dt><dd>${estimated(t('plan.heightRange', { low: facts.heightRangeCm[0], high: facts.heightRangeCm[1] }))}</dd>`
              : ''
          }
          ${facts.translucentRoof ? `<dt>${t('plan.roof')}</dt><dd>${t('plan.roofTranslucent')}</dd>` : ''}
          <dt>${t('plan.area')}</dt><dd>${estimated(t('plan.areaValue', { value: area }))}</dd>
          <dt>${t('plan.perimeter')}</dt><dd>${estimated(`${facts.perimeterCm} ${t('measures.unit')}`)}</dd>
        </dl></div>
      </section>
      <section class="group">
        <h2 class="section-label">${t('plan.walls')}</h2>
        <div class="card"><dl class="plan-rows">${facts.wallsCm
          .map((cm, i) => {
            const on = openingsOn(i);
            const count = (kind: OpeningKind) => on.filter((o) => o.kind === kind).length;
            const [doors, arches, windows] = [count('door'), count('arch'), count('window')];
            const note = [
              doors ? tn('plan.doorCount', doors) : '',
              arches ? tn('plan.archCount', arches) : '',
              windows ? tn('plan.windowCount', windows) : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return `<dt>${t('plan.wall', { n: i + 1 })}${note ? ` <span class="muted small">${note}</span>` : ''}</dt><dd>${estimated(`${cm} ${t('measures.unit')}`)}</dd>`;
          })
          .join('')}</dl></div>
      </section>
      ${
        facts.columnsCm.length
          ? `<section class="group">
        <h2 class="section-label">${t('plan.columnsTitle')}</h2>
        <div class="card"><dl class="plan-rows">${facts.columnsCm
          .map(
            ([a, b], i) =>
              `<dt>${t('plan.column', { n: i + 1 })}</dt><dd>${estimated(t('plan.columnSides', { a, b }))}</dd>`,
          )
          .join('')}</dl></div>
      </section>`
          : ''
      }
      ${plan.openings.length ? openingsSection(plan) : ''}
      <div class="actions-row">
        <button class="primary" data-act="svg">${icons.download()} ${t('plan.downloadSvg')}</button>
        <button class="secondary" data-act="dxf">${icons.download()} ${t('plan.downloadDxf')}</button>
      </div>
      <div data-role="draw"></div>
    </main>`,
  );

  $(app, '[data-act=svg]').addEventListener('click', () => {
    const caption = [
      room.name,
      t('plan.caption', { area, date: new Date(plan.createdAt).toLocaleDateString(getLocale()) }),
    ];
    save(
      new Blob([planSvg(plan, { unit: t('measures.unit'), caption })], { type: 'image/svg+xml' }),
      planFileName(room.name, 'svg'),
    );
  });
  $(app, '[data-act=dxf]').addEventListener('click', () => {
    save(new Blob([planDxf(plan)], { type: 'application/dxf' }), planFileName(room.name, 'dxf'));
  });
  void ArSession.supported().then((supported) => {
    if (!supported) return;
    $(app, '[data-role=draw]').innerHTML =
      `<a class="link-button" href="${href({ name: 'drawPlan', id })}">${t('plan.redraw')}</a>`;
  });

  bindMenu(app, [
    {
      label: t('plan.delete'),
      danger: true,
      run: async () => {
        if (!confirm(t('plan.confirmDelete'))) return;
        delete room.plan;
        await saveRoom(room);
        toast(t('plan.deleted'));
        location.hash = back.href;
      },
    },
  ]);
}

function openingsSection(plan: FloorPlan): string {
  const counters = { door: 0, window: 0, arch: 0 };
  const names = { door: 'plan.doorN', window: 'plan.windowN', arch: 'plan.archN' } as const;
  return `<section class="group">
    <h2 class="section-label">${t('plan.openingsTitle')}</h2>
    <div class="card"><dl class="plan-rows">${plan.openings
      .map((o) => {
        const n = ++counters[o.kind];
        const name = t(names[o.kind], { n });
        const width = Math.round((o.toM - o.fromM) * 100);
        const height = Math.round((o.topM - o.bottomM) * 100);
        const where =
          o.kind === 'window'
            ? t('plan.onWallSill', { wall: o.wall + 1, sill: Math.round(o.bottomM * 100) })
            : o.top === 'round'
              ? t('plan.onWallRound', { wall: o.wall + 1 })
              : t('plan.onWall', { wall: o.wall + 1 });
        return `<dt>${name} <span class="muted small">${where}</span></dt><dd><span class="chip chip-estimated">${t('chip.estimated')} · ${t('plan.readoutSize', { width, height })}</span></dd>`;
      })
      .join('')}</dl></div>
  </section>`;
}

/** Where a space has no plan yet: how to draw one, or why this device cannot. */
async function showDrawCard(card: HTMLElement, room: Room) {
  const supported = await ArSession.supported();
  card.innerHTML = supported
    ? `<p>${t('plan.none')}</p><a class="primary" href="${href({ name: 'drawPlan', id: room.id })}">${t('plan.draw')}</a>`
    : `<p class="muted">${t('plan.needsAr')}</p>`;
}

/** Saves a file the app made (a plan's SVG or DXF) to the device's downloads. */
export function save(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

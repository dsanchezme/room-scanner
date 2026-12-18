import type { Room } from '../db';
import { kindOf, profileOf } from '../kinds';
import { t, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { icons } from '../ui';
import { MAT_PAPERS, type MatPaper } from '../mat';
import { downloadMat } from './mat-sheet';

/**
 * The screen before the camera opens: a picture and three short steps instead of a paragraph
 * over the camera. Resolves when the user taps "Open camera"; `onStart` runs inside that tap,
 * because motion-sensor permission must be requested from a user gesture.
 */
export function showCoach(root: HTMLElement, room: Room, onStart: () => unknown): Promise<void> {
  const kind = kindOf(room);
  const profile = profileOf(room);
  const steps = (pattern: 'sphere' | 'orbit' | 'hand' | 'mat' | 'ar' | 'walk') =>
    `<ol class="coach-steps">${[1, 2, 3]
      .map(
        (n) =>
          `<li><span class="step-marker">${n}</span><span><strong>${t(`coach.${pattern}.${n}` as MessageKey)}</strong><span class="muted">${t(`coach.${pattern}.${n}.hint` as MessageKey)}</span></span></li>`,
      )
      .join('')}</ol>`;
  const body =
    profile.pattern === 'sphere'
      ? `${placesPlan(profile.recommendedSpots)}${steps('sphere')}
         ${kind === 'outdoor' ? `<p class="muted">${t('capture.intro.outdoor')}</p>` : ''}`
      : profile.pattern === 'orbit'
        ? `${orbitPlan()}${steps('orbit')}`
        : profile.pattern === 'hand'
          ? steps('hand')
          : profile.pattern === 'mat'
            ? `${matPlan()}${steps('mat')}${matDownloads()}`
            : profile.pattern === 'ar'
              ? `${orbitPlan()}${steps('ar')}`
              : profile.pattern === 'walk'
                ? steps('walk')
                : `<p class="coach-text">${t(`capture.intro.${kind}` as MessageKey)}</p>`;
  const tips =
    profile.pattern === 'hand'
      ? t('coach.tips.hand')
      : profile.pattern === 'mat'
        ? t('coach.tips.mat')
        : profile.pattern === 'ar'
          ? t('coach.tips.ar')
          : profile.pattern === 'walk'
            ? t('coach.tips.walk')
            : kind === 'object'
              ? t('coach.tips.object')
              : kind === 'facade' || kind === 'outdoor'
                ? ''
                : t('coach.tips');

  root.innerHTML = `<div class="coach">
      <div class="topbar"><a class="icon-button" href="${href({ name: 'space', id: room.id })}" aria-label="${t('common.close')}">${icons.close()}</a><span class="muted">${escapeHtml(room.name)}</span></div>
      <main class="content">
        <h1>${t(profile.pattern === 'hand' ? 'coach.title.hand' : profile.pattern === 'mat' ? 'coach.title.mat' : profile.pattern === 'ar' ? 'coach.title.ar' : profile.pattern === 'walk' ? 'coach.title.walk' : (`coach.title.${kind}` as MessageKey))}</h1>
        ${body}
      </main>
      <div class="bottom-action">
        ${tips ? `<p class="muted center small">${tips}</p>` : ''}
        <button class="primary" data-act="start">${t('coach.start')}</button>
      </div>
    </div>`;

  wireMatDownloads(root);
  return new Promise((resolve) => {
    $(root, '[data-act=start]').addEventListener('click', () => {
      onStart();
      resolve();
    });
  });
}

/**
 * An object seen from the side, the walk around it on the floor, and the phone at its three
 * heights (1 at chest height highlighted), each looking at the object.
 */
function orbitPlan(): string {
  const heights = [
    { y: 34, n: 2 },
    { y: 80, n: 1 },
    { y: 132, n: 3 },
  ];
  const phones = heights
    .map(
      ({ y, n }) =>
        `<line class="sight" x1="283" y1="${y}" x2="178" y2="112"/>` +
        `<circle cx="298" cy="${y}" r="15" class="${n === 1 ? 'place-now' : 'place-next'}"/>` +
        `<text x="298" y="${y + 5}" text-anchor="middle" class="${n === 1 ? 'place-now-text' : 'place-next-text'}">${n}</text>`,
    )
    .join('');
  return `<svg class="coach-plan" viewBox="0 0 340 200" role="img" aria-label="${t('coach.orbit.plan')}">
      <ellipse class="orbit-path" cx="170" cy="160" rx="150" ry="30"/>
      <rect class="dg-base" x="110" y="100" width="120" height="10" rx="2"/>
      <rect class="dg-base" x="118" y="110" width="7" height="50"/>
      <rect class="dg-base" x="215" y="110" width="7" height="50"/>
      ${phones}</svg>`;
}

/**
 * The scan mat seen from the side: the sheet on a table, the object on it, and the phone at its
 * three heights (1 highlighted), each looking at the object.
 */
function matPlan(): string {
  const heights = [
    { x: 292, y: 40, n: 2 },
    { x: 300, y: 92, n: 1 },
    { x: 304, y: 132, n: 3 },
  ];
  const phones = heights
    .map(
      ({ x, y, n }) =>
        `<line class="sight" x1="${x - 15}" y1="${y}" x2="170" y2="138"/>` +
        `<circle cx="${x}" cy="${y}" r="15" class="${n === 1 ? 'place-now' : 'place-next'}"/>` +
        `<text x="${x}" y="${y + 5}" text-anchor="middle" class="${n === 1 ? 'place-now-text' : 'place-next-text'}">${n}</text>`,
    )
    .join('');
  return `<svg class="coach-plan" viewBox="0 0 340 200" role="img" aria-label="${t('coach.mat.plan')}">
      <rect class="dg-base" x="30" y="160" width="280" height="8" rx="2"/>
      <rect class="mat-sheet" x="95" y="152" width="150" height="6"/>
      <rect class="dg-base" x="150" y="122" width="40" height="30" rx="3"/>
      ${phones}</svg>`;
}

/** Links to the printable scan mat, in both paper sizes. */
export function matDownloads(): string {
  return `<p class="muted small">${t('mat.print.intro')}</p>
    <div class="actions-row">${MAT_PAPERS.map(
      (paper) =>
        `<button type="button" class="secondary" data-mat-paper="${paper}">${t(`mat.print.${paper}`)}</button>`,
    ).join('')}</div>`;
}

/** Wires the scan mat links inside `root` (any screen that shows `matDownloads`). */
export function wireMatDownloads(root: HTMLElement) {
  root
    .querySelectorAll<HTMLButtonElement>('[data-mat-paper]')
    .forEach((button) => button.addEventListener('click', () => downloadMat(button.dataset.matPaper as MatPaper)));
}

/** Top view of a space with numbered places around it (1 highlighted). */
function placesPlan(places: number): string {
  const cx = 170;
  const cy = 100;
  const markers = Array.from({ length: places }, (_, i) => {
    const angle = -Math.PI * 0.75 + (i * 2 * Math.PI) / places;
    const x = Math.round(cx + Math.cos(angle) * 85);
    const y = Math.round(cy + Math.sin(angle) * 50);
    const first = i === 0;
    return `<circle cx="${x}" cy="${y}" r="15" class="${first ? 'place-now' : 'place-next'}"/><text x="${x}" y="${y + 5}" text-anchor="middle" class="${first ? 'place-now-text' : 'place-next-text'}">${i + 1}</text>`;
  }).join('');
  return `<svg class="coach-plan" viewBox="0 0 340 200" role="img" aria-label="${t('coach.plan')}">
      <rect class="dg-base" x="40" y="12" width="260" height="176" rx="4"/>${markers}</svg>`;
}

import type { Room } from '../db';
import { KIND_PROFILES, kindOf } from '../kinds';
import { t, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { icons } from '../ui';

/**
 * The screen before the camera opens: a picture and three short steps instead of a paragraph
 * over the camera. Resolves when the user taps "Open camera"; `onStart` runs inside that tap,
 * because motion-sensor permission must be requested from a user gesture.
 */
export function showCoach(root: HTMLElement, room: Room, onStart: () => unknown): Promise<void> {
  const kind = kindOf(room);
  const profile = KIND_PROFILES[kind];
  const body =
    profile.pattern === 'sphere'
      ? `${placesPlan(profile.recommendedSpots)}
         <ol class="coach-steps">${[1, 2, 3]
           .map(
             (n) =>
               `<li><span class="step-marker">${n}</span><span><strong>${t(`coach.sphere.${n}` as MessageKey)}</strong><span class="muted">${t(`coach.sphere.${n}.hint` as MessageKey)}</span></span></li>`,
           )
           .join('')}</ol>
         ${kind === 'outdoor' ? `<p class="muted">${t('capture.intro.outdoor')}</p>` : ''}`
      : `<p class="coach-text">${t(`capture.intro.${kind}` as MessageKey)}</p>`;

  root.innerHTML = `<div class="coach">
      <div class="topbar"><a class="icon-button" href="${href({ name: 'space', id: room.id })}" aria-label="${t('common.close')}">${icons.close()}</a><span class="muted">${escapeHtml(room.name)}</span></div>
      <main class="content">
        <h1>${t(`coach.title.${kind}` as MessageKey)}</h1>
        ${body}
      </main>
      <div class="bottom-action">
        ${kind === 'facade' || kind === 'outdoor' ? '' : `<p class="muted center small">${t('coach.tips')}</p>`}
        <button class="primary" data-act="start">${t('coach.start')}</button>
      </div>
    </div>`;

  return new Promise((resolve) => {
    $(root, '[data-act=start]').addEventListener('click', () => {
      onStart();
      resolve();
    });
  });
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

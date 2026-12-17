import { listAllRooms, listProjects, newProject, saveProject, type Project, type Room } from '../db';
import { suggestProject } from '../projects';
import { isObjectScan } from '../objects';
import { currentPosition } from '../geo';
import { resumeCandidate, statusCounts, groupByFloor, type SpaceStatus } from '../status';
import { t, tn } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { frame, icons, openSheet, toast, withBusy } from '../ui';
import { formatDate, loadFacts, projectName, spaceStatus } from './common';
import { getAccessToken, hasToken, isGoogleConfigured, wantsGoogle } from '../google-auth';
import { ensureSync, syncState } from './sync-runner';

/** Home tab: "you are here", "continue where you left off", and the project list. */

interface SpaceRow {
  room: Room;
  status: SpaceStatus;
  updatedAt?: number;
  pendingRequired: number;
}

export async function showProjects(app: HTMLElement) {
  const projects = await listProjects();
  // Scanned objects have their own tab; this one is about projects.
  const rooms = (await listAllRooms()).filter((room) => !isObjectScan(room));
  const rows: SpaceRow[] = await Promise.all(
    rooms.map(async (room) => {
      const facts = await loadFacts(room);
      return { room, status: spaceStatus(facts), updatedAt: room.updatedAt, pendingRequired: facts.pendingRequired };
    }),
  );
  const byProject = new Map<string, SpaceRow[]>();
  for (const row of rows) byProject.set(row.room.projectId, [...(byProject.get(row.room.projectId) ?? []), row]);
  const resume = resumeCandidate(rows);
  const resumeProject = resume && projects.find((p) => p.id === resume.room.projectId);

  app.innerHTML = frame(
    'projects',
    `<header class="page-head"><h1>${t('projects.title')}</h1></header>
    <main class="content">
      ${syncCard(projects.length)}
      <div data-role="here"></div>
      ${resume && resumeProject ? resumeCard(resume, resumeProject) : ''}
      ${projects.length ? `<h2 class="section-label">${t('projects.title')}</h2>` : `<p class="empty">${t('projects.empty')}</p>`}
      ${projects.map((p) => projectCard(p, byProject.get(p.id) ?? [])).join('')}
    </main>
    <div class="bottom-action"><button class="primary" data-act="new">${icons.plus()}${t('projects.new')}</button></div>`,
  );

  $(app, '[data-act=new]').addEventListener('click', () => openNewProject());
  app
    .querySelector<HTMLButtonElement>('[data-act=sync]')
    ?.addEventListener('click', (e) => void syncFromClick(e.currentTarget as HTMLButtonElement));
  void showNearby($(app, '[data-role=here]'), projects);
}

/**
 * Asks for one tap to bring projects from the user's other devices. Google's token does not
 * survive a reload and getting one needs a tap, so this shows on each visit until the user taps
 * (or, for users who never connected Google, while they have no projects yet).
 */
function syncCard(projectCount: number) {
  if (!isGoogleConfigured() || hasToken()) return '';
  const connected = wantsGoogle();
  if (!connected && projectCount) return '';
  return `<div class="card send-card">
      <span class="grow"><strong>${t(connected ? 'sync.card.title' : 'sync.card.signInTitle')}</strong><span class="muted small">${t(connected ? 'sync.card.hint' : 'sync.card.signInHint')}</span></span>
      <button class="secondary" data-act="sync">${t(connected ? 'sync.now' : 'sync.signIn')}</button>
    </div>`;
}

async function syncFromClick(button: HTMLButtonElement) {
  try {
    await withBusy(button, t('sync.running'), async () => {
      await getAccessToken(); // may open Google's popup: needs this click
      await ensureSync();
    });
  } catch (error) {
    console.error('Google sign-in failed', error);
    toast(t('sync.failed.drive'), true);
    return;
  }
  const { phase, error } = syncState();
  if (phase === 'failed') toast(t(error === 'newerApp' ? 'sync.failed.newerApp' : 'sync.failed.drive'), true);
  else toast(t('sync.done'));
  // The screen is redrawn when the sync changed something; otherwise drop the card here.
  if (button.isConnected && phase !== 'failed') button.closest('.card')?.remove();
}

function resumeCard(row: SpaceRow, project: Project) {
  const target =
    row.status === 'measuring'
      ? href({ name: 'measures', id: row.room.id, index: 0 })
      : href({ name: 'space', id: row.room.id });
  const detail = row.status === 'measuring' ? tn('status.measuring', row.pendingRequired) : t('status.capturing');
  return `<h2 class="section-label">${t('projects.resume')}</h2>
    <a class="card row-card" href="${target}">
      <span class="badge badge-${row.status === 'measuring' ? 'warn' : 'active'}">${row.status === 'measuring' ? icons.measure() : icons.camera()}</span>
      <span class="grow"><strong>${escapeHtml(row.room.name)} · ${escapeHtml(projectName(project))}</strong><span class="muted">${detail}</span></span>
      ${icons.chevron()}
    </a>`;
}

function projectCard(project: Project, rows: SpaceRow[]) {
  const counts = statusCounts(rows.map((r) => r.status));
  const floors = groupByFloor(rows.map((r) => r.room)).length;
  const started = counts.capturing + counts.measuring;
  const segments = [
    ['done', counts.sent + counts.modeled],
    ['active', counts.ready + started],
    ['none', counts.new],
  ] as const;
  const legend = [
    counts.modeled && tn('projects.legend.modeled', counts.modeled),
    counts.sent && tn('projects.legend.sent', counts.sent),
    counts.ready && tn('projects.legend.ready', counts.ready),
    started && tn('projects.legend.started', started),
    counts.new && tn('projects.legend.new', counts.new),
  ].filter(Boolean);
  const summary = [
    floors ? tn('projects.floors', floors) : '',
    tn('projects.spaces', rows.length),
    project.location ? '' : t('projects.noLocation'),
  ].filter(Boolean);
  const lastChange = Math.max(project.createdAt, ...rows.map((r) => r.updatedAt ?? 0));
  return `<a class="card project-card" href="${href({ name: 'project', id: project.id })}">
      <span class="title-row"><strong class="title">${escapeHtml(projectName(project))}</strong><span class="muted small">${formatDate(lastChange)}</span></span>
      <span class="muted">${escapeHtml(summary.join(' · '))}</span>
      ${
        rows.length
          ? `<span class="segments" aria-hidden="true">${segments
              .filter(([, n]) => n > 0)
              .map(([tone, n]) => `<span class="seg-${tone}" style="flex:${n}"></span>`)
              .join('')}</span>
             <span class="legend small">${legend.map((l) => escapeHtml(String(l))).join(' · ')}</span>`
          : ''
      }
    </a>`;
}

/**
 * Shows "You are here" when the user already allowed location and a saved project is nearby.
 * It never asks for permission by itself: that would pop a prompt on every visit.
 */
async function showNearby(slot: HTMLElement, projects: Project[]) {
  if (!projects.some((p) => p.location)) return;
  try {
    const permission = await navigator.permissions?.query({ name: 'geolocation' });
    if (permission?.state !== 'granted') return;
  } catch {
    return;
  }
  const match = suggestProject(projects, await currentPosition());
  if (!match || !slot.isConnected) return;
  slot.innerHTML = `<a class="card row-card here" href="${href({ name: 'project', id: match.id })}">
      <span class="badge badge-accent">${icons.pin()}</span>
      <span class="grow"><span class="accent small">${t('projects.here')}</span><strong>${escapeHtml(projectName(match))}</strong></span>
      <span class="accent strong">${t('projects.open')}</span>
    </a>`;
}

function openNewProject() {
  const { sheet } = openSheet(
    `<form class="sheet-form">
      <h2>${t('newProject.title')}</h2>
      <label class="field">${t('newProject.name')}<input name="name" required maxlength="60" placeholder="${t('newProject.placeholder')}"></label>
      <label class="toggle-row">
        <span class="badge badge-accent">${icons.pin()}</span>
        <span class="grow"><strong>${t('newProject.remember')}</strong><span class="muted small">${t('newProject.rememberHint')}</span></span>
        <input type="checkbox" class="switch" name="remember" checked>
      </label>
      <div class="actions">
        <button class="primary">${t('newProject.submit')}</button>
        <button type="button" class="ghost" data-act="cancel">${t('common.cancel')}</button>
      </div>
    </form>`,
    t('newProject.title'),
  );
  sheet.querySelector('form')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const data = new FormData(form);
    const remember = !!data.get('remember');
    const project = await withBusy(
      $<HTMLButtonElement>(form, 'button.primary'),
      t(remember ? 'project.locating' : 'common.saving'),
      async () => {
        // Location is optional: without permission or a fix the project simply has none.
        const here = remember ? await currentPosition() : null;
        const created = newProject(String(data.get('name')), here ?? undefined);
        await saveProject(created);
        return created;
      },
    );
    location.hash = href({ name: 'project', id: project.id });
  });
}

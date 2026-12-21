import { ArSession } from '../ar-session';
import { deleteProject, getProject, listRooms, newRoom, saveProject, saveRoom, type Room } from '../db';
import { currentPosition } from '../geo';
import { SPACE_KINDS, type SpaceKind } from '../kinds';
import { groupByFloor } from '../status';
import { t, tn, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { askText, bindMenu, frame, icons, openSheet, toast, topBar, withBusy, withBusyToast } from '../ui';
import { loadFacts, projectName, spaceStatus, statusLine } from './common';

/** A project: its spaces grouped by floor, with each space's status. Admin actions live in "⋯". */

export async function showProject(app: HTMLElement, id: string) {
  const project = await getProject(id);
  if (!project) {
    location.hash = href({ name: 'projects' });
    return;
  }
  const rooms = await listRooms(id);
  const lines = new Map<string, string>();
  await Promise.all(
    rooms.map(async (room) => {
      const facts = await loadFacts(room);
      lines.set(room.id, statusLine(spaceStatus(facts), facts));
    }),
  );
  // Oldest first inside a floor reads like the order the user created them in.
  const floors = groupByFloor([...rooms].reverse());
  const summary = [
    tn('projects.spaces', rooms.length),
    floors.length ? tn('projects.floors', floors.length) : '',
    t(project.location ? 'projects.withLocation' : 'projects.noLocation'),
  ].filter(Boolean);

  app.innerHTML = frame(
    'projects',
    `${topBar({ back: { href: href({ name: 'projects' }), label: t('projects.title') }, menu: true })}
    <header class="page-head"><h1>${escapeHtml(projectName(project))}</h1><p class="muted">${escapeHtml(summary.join(' · '))}</p></header>
    <main class="content">
      ${rooms.length ? '' : `<p class="empty">${t('project.empty')}</p>`}
      ${floors
        .map(
          ({ floor, spaces }) => `<section class="group">
            <div class="section-head"><h2 class="section-label">${escapeHtml(t('project.floor', { floor }))}</h2>
              <a class="link-button small" href="${href({ name: 'floor', id, floor })}">${t('project.floorPlan')}</a></div>
            ${spaces.map((room) => spaceRow(room, lines.get(room.id) ?? '')).join('')}
          </section>`,
        )
        .join('')}
    </main>
    <div class="bottom-action"><button class="primary" data-act="add">${icons.plus()}${t('project.addSpace')}</button></div>`,
  );

  $(app, '[data-act=add]').addEventListener('click', () => openNewSpace(id, floors.at(-1)?.floor ?? '1'));
  bindMenu(app, [
    {
      label: t('project.rename'),
      run: async () => {
        const name = await askText(t('project.rename'), t('newProject.name'), project.name);
        if (!name) return;
        project.name = name;
        await saveProject(project);
        toast(t('project.renamed'));
        void showProject(app, id);
      },
    },
    {
      label: t('project.updateLocation'),
      run: async () => {
        const here = await withBusyToast(t('project.locating'), currentPosition);
        if (!here) return toast(t('project.locationFailed'), true);
        project.location = here;
        await saveProject(project);
        toast(t('project.located'));
        void showProject(app, id);
      },
    },
    {
      label: t('project.delete'),
      danger: true,
      run: async () => {
        if (!confirm(t('project.confirmDelete', { name: projectName(project), spaces: rooms.length }))) return;
        await withBusyToast(t('common.deleting'), () => deleteProject(id));
        location.hash = href({ name: 'projects' });
      },
    },
  ]);
}

function spaceRow(room: Room, line: string) {
  return `<a class="card row-card" href="${href({ name: 'space', id: room.id })}">
      <span class="grow"><strong>${escapeHtml(room.name)}</strong>${line}</span>
      ${icons.chevron()}
    </a>`;
}

function openNewSpace(projectId: string, suggestedFloor: string) {
  const kinds = SPACE_KINDS.map(
    (kind, i) => `<label class="kind-option">
        <input type="radio" name="kind" value="${kind}" ${i === 0 ? 'checked' : ''}>
        <span><strong>${t(`kind.${kind}` as MessageKey)}</strong><span class="muted small">${t(`kind.${kind}.hint` as MessageKey)}</span></span>
      </label>`,
  ).join('');
  const { sheet } = openSheet(
    `<form class="sheet-form">
      <h2>${t('newSpace.title')}</h2>
      <label class="field">${t('newSpace.name')}<input name="name" required maxlength="60" placeholder="${t('newSpace.placeholder')}"></label>
      <fieldset class="kinds"><legend>${t('newSpace.kind')}</legend>${kinds}</fieldset>
      <label class="field">${t('newSpace.floor')}<input name="floor" required maxlength="10" value="${escapeHtml(suggestedFloor)}" inputmode="numeric"></label>
      <p class="muted small" data-role="ar-note" hidden>${t('newSpace.ar')}</p>
      <div class="actions">
        <button class="primary">${t('newSpace.submit')}</button>
        <button type="button" class="ghost" data-act="cancel">${t('common.cancel')}</button>
      </div>
    </form>`,
    t('newSpace.title'),
  );
  // A phone with AR scans rooms by walking round them (`WALK_PROFILE`): chosen for the user, not asked.
  let arSupported = false;
  const arNote = sheet.querySelector<HTMLElement>('[data-role=ar-note]')!;
  const kindOfForm = () => String(new FormData(sheet.querySelector('form')!).get('kind'));
  const showNote = () => (arNote.hidden = !arSupported || kindOfForm() !== 'room');
  sheet.querySelectorAll('input[name=kind]').forEach((input) => input.addEventListener('change', showNote));
  void ArSession.supported().then((supported) => {
    arSupported = supported;
    showNote();
  });
  sheet.querySelector('form')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const data = new FormData(form);
    const kind = String(data.get('kind')) as SpaceKind;
    const mode = arSupported && kind === 'room' ? 'ar' : 'sphere';
    const room = newRoom(projectId, String(data.get('name')), String(data.get('floor')), kind, Date.now(), mode);
    await withBusy($<HTMLButtonElement>(form, 'button.primary'), t('common.saving'), () => saveRoom(room));
    location.hash = href({ name: 'space', id: room.id });
  });
}

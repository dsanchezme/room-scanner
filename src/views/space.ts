import { unzip } from 'fflate';
import { addShots, countShots, deleteRoom, getProject, getRoom, listShots, saveRoom, uid, type Room } from '../db';
import { shotsFromArchive } from '../archive-import';
import { DriveClient } from '../drive';
import { getAccessToken, isGoogleConfigured } from '../google-auth';
import { hasRings, kindOf, profileOf, usesAr, type CaptureKind } from '../kinds';
import { ArSession } from '../ar-session';
import { parsePlan, planFacts } from '../floor-plan';
import { captureProgress, firstPendingIndex, nextStep, stepStates, STEPS, type Step, type StepState } from '../status';
import { getLocale, t, tn, type MessageKey } from '../i18n';
import { escapeHtml } from '../html';
import { href } from '../router';
import {
  askText,
  bindMenu,
  frame,
  icons,
  loadingLine,
  measureChip,
  toast,
  topBar,
  withBusy,
  withBusyToast,
} from '../ui';
import { formatDate, loadFacts, projectName, tabOfCapture } from './common';
import { isObjectScan } from '../objects';

/**
 * A space (or a scanned object): its four steps, what each holds, and one main button for the
 * next step. An object shows under the Objects tab and goes back to the object library.
 */

export async function showSpace(app: HTMLElement, id: string) {
  const room = await getRoom(id);
  if (!room) {
    location.hash = href({ name: 'projects' });
    return;
  }
  const project = await getProject(room.projectId);
  const facts = await loadFacts(room);
  const states = stepStates(facts);
  const next = nextStep(facts);
  const progress = captureProgress(facts, facts.shotsPerSpot);
  const shots = progress.shots ? await listShots(id) : [];
  const thumbs = shots.slice(-5).map((s) => URL.createObjectURL(s.blob));
  addEventListener('hashchange', () => thumbs.forEach((u) => URL.revokeObjectURL(u)), { once: true });
  const kind = kindOf(room);
  const isObject = isObjectScan(room);
  const backTo = isObject
    ? { href: href({ name: 'objects' }), label: t('objects.title') }
    : {
        href: href({ name: 'project', id: room.projectId }),
        label: project ? projectName(project) : t('common.back'),
      };
  const pattern = profileOf(room).pattern;

  const body: Record<Step, string> = {
    capture: captureBody(room, progress, thumbs, usesAr(profileOf(room).pattern)),
    measure: measureBody(room),
    process: '',
    view: '',
  };
  const subtitle: Record<Step, string> = {
    capture: !progress.shots
      ? t('space.capture.none')
      : t(
          pattern === 'walk'
            ? 'space.capture.walk'
            : pattern === 'path'
              ? 'space.capture.passes'
              : hasRings(pattern)
                ? 'space.capture.rings'
                : pattern === 'hand'
                  ? 'space.capture.turns'
                  : 'space.capture.places',
          {
            shots: progress.shots,
            done: progress.done,
            total: progress.total,
          },
        ),
    measure: t('space.measure.summary', {
      done: room.measures.filter((m) => m.required && m.valueCm != null).length,
      total: room.measures.filter((m) => m.required).length,
    }),
    process: facts.sentAt ? t('space.process.sent', { date: formatDate(facts.sentAt) }) : t('space.process.todo'),
    view: facts.hasModel ? t('space.view.ready') : t('space.view.later'),
  };
  const targets: Partial<Record<Step, string>> = {
    capture: href({ name: 'capture', id }),
    measure: href({ name: 'measures', id, index: firstPendingIndex(room.measures) }),
    process: href({ name: 'process', id }),
    view: href({ name: 'view', id }),
  };
  const cta = ctaFor(next, progress.shots > 0, usesAr(profileOf(room).pattern));
  const ctaHref = targets[next] ?? targets.process!;
  const showSkip = next === 'measure' && states.capture === 'done';
  // The plan is a guide, not a lock: photos already taken can be processed before it is complete.
  const showEarly = next === 'capture' && progress.shots > 0;

  const kindLine = isObject
    ? t('kind.object')
    : `${t(`kind.${kind}` as MessageKey)} · ${escapeHtml(t('project.floor', { floor: room.floor }))}`;

  app.innerHTML = frame(
    tabOfCapture(room),
    `${topBar({ back: backTo, menu: true })}
    <header class="page-head inline"><h1>${escapeHtml(room.name)}</h1><span class="muted">${kindLine}</span></header>
    <main class="content">
      <ol class="steps">${STEPS.map((step, i) => stepCard(step, i, states[step], subtitle[step], body[step], targets[step], isObject)).join('')}</ol>
      ${hasFloorPlan(kind) ? '<div data-role="plan"></div>' : ''}
    </main>
    <div class="bottom-action">
      <a class="primary" href="${ctaHref}">${cta}</a>
      ${showSkip ? `<a class="link-button" href="${href({ name: 'process', id })}">${t('space.skipMeasures')}</a>` : ''}
      ${showEarly ? `<a class="link-button" href="${href({ name: 'process', id })}">${t('space.processEarly')}</a>` : ''}
    </div>`,
  );

  const planSlot = app.querySelector<HTMLElement>('[data-role=plan]');
  if (planSlot) void showPlanCard(planSlot, room);

  app.querySelector<HTMLButtonElement>('[data-act=fetch-photos]')?.addEventListener('click', async (e) => {
    const button = e.currentTarget as HTMLButtonElement;
    try {
      const count = await withBusy(button, t('space.photos.fetching'), async () => {
        await getAccessToken(); // may open Google's popup: needs this click
        return fetchPhotos(id);
      });
      toast(count ? tn('space.photos.fetched', count) : t('space.photos.none'), !count);
      void showSpace(app, id);
    } catch (error) {
      console.error('Downloading photos from Drive failed', error);
      toast(t('space.photos.failed'), true);
    }
  });

  bindMenu(app, [
    {
      label: t('space.rename'),
      run: async () => {
        const name = await askText(t('space.rename'), t('newSpace.name'), room.name);
        if (!name) return;
        room.name = name;
        await saveRoom(room);
        toast(t('space.renamed'));
        void showSpace(app, id);
      },
    },
    {
      label: t(isObject ? 'object.delete' : 'space.delete'),
      danger: true,
      run: async () => {
        if (!confirm(t('space.confirmDelete', { name: room.name, count: progress.shots }))) return;
        await withBusyToast(t('common.deleting'), () => deleteRoom(id));
        location.hash = backTo.href;
      },
    },
  ]);
}

/** Downloads the space's capture archive from Drive and stores its photos here; returns how many. */
async function fetchPhotos(roomId: string): Promise<number> {
  const drive = new DriveClient(getAccessToken);
  const capture = await drive.findCapture(roomId);
  if (!capture) return 0;
  const archive = new Uint8Array(await (await drive.download(capture.id)).arrayBuffer());
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) =>
    unzip(archive, (err, out) => (err ? reject(err) : resolve(out))),
  );
  const shots = shotsFromArchive(files, roomId, uid);
  // Another tap may have finished first: never store the same photos twice.
  if (await countShots(roomId)) return 0;
  await addShots(shots);
  return shots.length;
}

/** Spaces with a floor plan drawn with AR: rooms and open outdoor spaces (not stairs or facades). */
const hasFloorPlan = (kind: CaptureKind) => kind === 'room' || kind === 'outdoor';

/**
 * The floor plan drawn with AR: a card that opens it, or, on a phone with AR, a button to draw
 * one. A plan synced from another device shows on any device; drawing needs AR.
 */
async function showPlanCard(slot: HTMLElement, room: Room) {
  const plan = parsePlan(room.plan);
  if (plan) {
    const facts = planFacts(plan);
    const parts = [
      t('plan.areaValue', { value: facts.areaM2.toLocaleString(getLocale(), { maximumFractionDigits: 1 }) }),
      tn('plan.wallCount', facts.wallsCm.length),
      ...(facts.doors ? [tn('plan.doorCount', facts.doors)] : []),
      ...(facts.arches ? [tn('plan.archCount', facts.arches)] : []),
      ...(facts.windows ? [tn('plan.windowCount', facts.windows)] : []),
    ];
    slot.innerHTML = `<a class="card row-card" href="${href({ name: 'plan', id: room.id })}">
        <span class="grow"><strong>${t('plan.title')}</strong><span class="muted small">${escapeHtml(parts.join(' · '))}</span></span>
        ${icons.chevron()}
      </a>`;
    return;
  }
  slot.innerHTML = loadingLine(t('plan.checkingAr'), 'muted small');
  if (!(await ArSession.supported())) {
    slot.innerHTML = '';
    return;
  }
  slot.innerHTML = `<a class="card row-card" href="${href({ name: 'drawPlan', id: room.id })}">
      <span class="grow"><strong>${t('plan.draw')}</strong><span class="muted small">${t('plan.drawHint')}</span></span>
      ${icons.chevron()}
    </a>`;
}

/**
 * The main button's label. A capture placed with AR tracking cannot take more photos later (a new
 * AR session has a space of its own), so with photos it offers to scan again, not to go on.
 */
function ctaFor(step: Step, hasPhotos: boolean, ar: boolean): string {
  if (step === 'capture') return t(!hasPhotos ? 'space.cta.capture' : ar ? 'space.cta.again' : 'space.cta.continue');
  if (step === 'measure') return t('space.cta.measure');
  if (step === 'process') return t('space.cta.process');
  return t('space.cta.view');
}

function stepCard(
  step: Step,
  index: number,
  state: StepState,
  subtitle: string,
  body: string,
  target: string | undefined,
  isObject: boolean,
) {
  const marker = state === 'done' ? icons.check() : String(index + 1);
  // An object has a model but no floor plan.
  const title = t(isObject && step === 'view' ? 'object.step.view' : (`space.step.${step}` as MessageKey));
  const heading = target && state !== 'current' ? `<a href="${target}">${title}</a>` : title;
  return `<li class="step step-${state}">
      <div class="step-head">
        <span class="step-marker" aria-hidden="true">${marker}</span>
        <span class="grow"><strong>${heading}</strong><span class="muted small">${escapeHtml(subtitle)}</span></span>
      </div>
      ${body}
    </li>`;
}

/** The capture step: the last photos, and a button to add more, or with AR to scan again (it replaces them). */
function captureBody(room: Room, progress: { shots: number }, thumbs: string[], ar: boolean) {
  if (!progress.shots) {
    // A space synced from another device: its photos are in the .zip it saved to Drive.
    if (!room.driveSavedAt || !isGoogleConfigured()) return '';
    return `<p class="muted small indent">${t('space.photos.elsewhere')}</p>
      <button class="chip-button indent" data-act="fetch-photos">${t('space.photos.fetch')}</button>`;
  }
  const more = progress.shots - thumbs.length;
  return `<div class="thumbs indent" aria-hidden="true">${thumbs.map((u) => `<img src="${u}" alt="">`).join('')}${
    more > 0 ? `<span class="more">+${more}</span>` : ''
  }</div>
  ${ar ? `<p class="muted small indent">${t('space.capture.againHint')}</p>` : ''}
  <a class="chip-button indent" href="${href({ name: 'capture', id: room.id })}">${t(ar ? 'space.cta.again' : 'space.capture.add')}</a>`;
}

function measureBody(room: Room) {
  return `<ul class="measure-list indent">${room.measures
    .map(
      (m, i) => `<li><a href="${href({ name: 'measures', id: room.id, index: i })}">
        <span>${t(`measure.${m.key}` as MessageKey)}${m.required ? '' : ` <span class="muted small">${t('measures.optionalSuffix')}</span>`}</span>
        ${measureChip(m.valueCm)}
      </a></li>`,
    )
    .join('')}</ul>`;
}

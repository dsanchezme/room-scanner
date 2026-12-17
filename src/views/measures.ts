import { getRoom, parseMeasure, saveRoom } from '../db';
import { measureDiagram } from '../diagrams';
import { t, type MessageKey } from '../i18n';
import { escapeHtml, $ } from '../html';
import { href } from '../router';
import { frame, icons, measureChip, topBar } from '../ui';
import { tabOfCapture } from './common';

/**
 * Tape measurements, one at a time: a drawing of where to measure, one big field, and the list
 * of all measurements to jump between them. Values save as they are typed; nothing is invented:
 * an empty field is PENDING.
 */

const SAVE_DELAY_MS = 400;

export async function showMeasures(app: HTMLElement, id: string, requestedIndex: number) {
  const room = await getRoom(id);
  if (!room || !room.measures.length) {
    location.hash = href({ name: 'projects' });
    return;
  }
  const index = Math.min(requestedIndex, room.measures.length - 1);
  const current = room.measures[index];
  const name = t(`measure.${current.key}` as MessageKey);
  const isLast = index === room.measures.length - 1;
  const nextHref = isLast ? href({ name: 'space', id }) : href({ name: 'measures', id, index: index + 1 });

  app.innerHTML = frame(
    tabOfCapture(room),
    `${topBar({
      back: { href: href({ name: 'space', id }), label: room.name },
      aside: `<span class="saved-note">${icons.check()}${t('measures.autosave')}</span>`,
    })}
    <main class="content measures">
      <div class="diagram-card">${measureDiagram(current.key, escapeHtml(t('measures.diagram', { name })))}</div>
      <div class="measure-head">
        <span class="muted small">${t('measures.step', {
          n: index + 1,
          total: room.measures.length,
          need: t(current.required ? 'measures.required' : 'measures.optional'),
        })}</span>
        <label for="measure-input" class="measure-name">${name}</label>
        <span class="muted">${t(`measure.${current.key}.hint` as MessageKey)}</span>
      </div>
      <div class="big-input">
        <input id="measure-input" inputmode="decimal" autocomplete="off" placeholder="0" value="${current.valueCm ?? ''}" aria-describedby="measure-error">
        <span>${t('measures.unit')}</span>
      </div>
      <p id="measure-error" class="error-text" hidden>${t('measures.invalid')}</p>
      <ul class="measure-list">${room.measures
        .map(
          (
            m,
            i,
          ) => `<li><a href="${href({ name: 'measures', id, index: i })}" ${i === index ? 'aria-current="step"' : ''}>
            <span>${t(`measure.${m.key}` as MessageKey)}${m.required ? '' : ` <span class="muted small">${t('measures.optionalSuffix')}</span>`}</span>
            <span data-chip="${i}">${measureChip(m.valueCm)}</span>
          </a></li>`,
        )
        .join('')}</ul>
    </main>
    <div class="bottom-action row">
      <a class="square-button" href="${href({ name: 'measure' })}" aria-label="${t('measures.quick')}" title="${t('measures.quick')}">${icons.camera()}</a>
      <a class="primary grow" href="${nextHref}">${t(isLast ? 'measures.done' : 'measures.next')}</a>
    </div>`,
  );

  const input = $<HTMLInputElement>(app, '#measure-input');
  const error = $(app, '#measure-error');
  const chip = $(app, `[data-chip="${index}"]`);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const save = async () => {
    clearTimeout(timer);
    const raw = input.value.trim();
    const value = parseMeasure(raw);
    const invalid = raw !== '' && value == null;
    error.hidden = !invalid;
    input.setAttribute('aria-invalid', String(invalid));
    if (invalid || current.valueCm === value) return;
    current.valueCm = value;
    chip.innerHTML = measureChip(value);
    await saveRoom(room);
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY_MS);
  });
  input.addEventListener('change', () => void save());
  // Leaving by a link (Next, a list row, Back) first saves whatever is typed, so the next
  // screen reads the new value.
  const leave = async (target: string) => {
    await save();
    location.hash = target;
  };
  $(app, '.frame').addEventListener('click', (e) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    e.preventDefault();
    void leave(link.getAttribute('href')!);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void leave(nextHref);
  });
  if (current.valueCm == null) input.focus();
}

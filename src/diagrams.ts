import type { MeasureKey } from './db';

/**
 * Small line drawings that show where to put the tape for each measurement. Pure: returns SVG
 * markup with the measured dimension marked `class="dg-hl"`; colours come from the stylesheet.
 */

type Drawing = 'plan' | 'section' | 'stairsSide' | 'stairsTop' | 'facade' | 'object';

const DRAWING_OF: Record<MeasureKey, Drawing> = {
  length: 'plan',
  width: 'plan',
  diagonal: 'plan',
  door: 'plan',
  height: 'section',
  stepRise: 'stairsSide',
  stepRun: 'stairsSide',
  stairWidth: 'stairsTop',
  facadeWidth: 'facade',
  objectLength: 'object',
  objectWidth: 'object',
  objectHeight: 'object',
};

/** Dimension lines per drawing; the one for the requested key is highlighted. */
const LINES: Partial<Record<MeasureKey, string>> = {
  length: '<line x1="30" y1="32" x2="210" y2="32"/>',
  width: '<line x1="36" y1="25" x2="36" y2="135"/>',
  diagonal: '<line x1="28" y1="22" x2="212" y2="138"/>',
  door: '<line x1="152" y1="145" x2="193" y2="145"/>',
  height: '<line x1="120" y1="22" x2="120" y2="138"/>',
  stepRise: '<line x1="152" y1="88" x2="152" y2="116"/>',
  stepRun: '<line x1="126" y1="82" x2="152" y2="82"/>',
  stairWidth: '<line x1="70" y1="40" x2="70" y2="120"/>',
  facadeWidth: '<line x1="22" y1="146" x2="218" y2="146"/>',
  objectLength: '<line x1="50" y1="150" x2="170" y2="150"/>',
  objectWidth: '<line x1="180" y1="148" x2="218" y2="120"/>',
  objectHeight: '<line x1="226" y1="30" x2="226" y2="110"/>',
};

const BASE: Record<Drawing, string> = {
  plan:
    '<rect class="dg-base" x="20" y="15" width="200" height="130" rx="2"/>' +
    '<rect class="dg-gap" x="150" y="141" width="45" height="8"/>' +
    '<path class="dg-swing" d="M150 145 A45 45 0 0 1 195 100"/>',
  section:
    '<rect class="dg-base" x="70" y="15" width="100" height="130" rx="2"/><line class="dg-floor" x1="40" y1="145" x2="200" y2="145"/>',
  stairsSide:
    '<path class="dg-base" d="M30 145 V130 H56 V116 H82 V102 H108 V88 H134 V74 H160 V60 H186 V46 H212 V145 Z"/>',
  stairsTop:
    '<rect class="dg-base" x="60" y="30" width="140" height="100" rx="2"/>' +
    '<path class="dg-step" d="M80 30 V130 M100 30 V130 M120 30 V130 M140 30 V130 M160 30 V130 M180 30 V130"/>',
  facade:
    '<rect class="dg-base" x="30" y="40" width="180" height="100" rx="2"/><path class="dg-base" d="M30 40 L120 10 L210 40"/>' +
    '<rect class="dg-step" x="105" y="95" width="30" height="45"/><rect class="dg-step" x="50" y="60" width="35" height="25"/><rect class="dg-step" x="155" y="60" width="35" height="25"/>',
  // An object as a box seen from the front and a little from above: length is its longest side.
  object:
    '<path class="dg-base" d="M50 60 H170 V140 H50 Z M50 60 L90 30 H210 L170 60 M170 140 L210 110 V30"/>' +
    '<line class="dg-floor" x1="30" y1="140" x2="50" y2="140"/>',
};

export function drawingFor(key: MeasureKey): Drawing {
  return DRAWING_OF[key];
}

/** SVG for one measurement. `label` is the accessible name (already translated, already escaped). */
export function measureDiagram(key: MeasureKey, label: string): string {
  const drawing = DRAWING_OF[key];
  const keysInDrawing = (Object.keys(DRAWING_OF) as MeasureKey[]).filter((k) => DRAWING_OF[k] === drawing);
  const lines = keysInDrawing
    .map((k) => (LINES[k] ?? '').replace('<line ', `<line class="${k === key ? 'dg-hl' : 'dg-dim'}" `))
    .join('');
  return `<svg class="diagram" viewBox="0 0 240 160" role="img" aria-label="${label}">${BASE[drawing]}${lines}</svg>`;
}

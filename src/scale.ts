import type { Dimension, ModelResult } from './model-format';

/**
 * Turning tape measurements into a model's scale and dimensions. Shared by the PC engine
 * (`engine/src/analysis.ts`) and processing on the phone (`phone-object.ts`), so both label
 * values the same way: a taped value is `MEASURED`, a size read off a scaled model is
 * `ESTIMATED`, and anything without a scale is `PENDING`. Pure.
 */

export interface TapeMeasure {
  key: string;
  valueCm: number | null;
}

/** One tape value paired with the same length in the model, in model units. */
export interface ScaleSample {
  key: string;
  meters: number;
  modelUnits: number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Meters per model unit from the samples: their median, with how much they disagree. */
export function solveScale(samples: readonly ScaleSample[]): ModelResult['scale'] {
  if (!samples.length) return { status: 'PENDING', factor: null, sources: [], spread: null };
  const factors = samples.map((s) => s.meters / s.modelUnits);
  const factor = median(factors);
  const spread = (Math.max(...factors) - Math.min(...factors)) / factor;
  return {
    status: 'ESTIMATED',
    factor,
    sources: samples.map((s) => s.key),
    spread: Math.round(spread * 1000) / 1000,
  };
}

/** Key of the scan mat as a source of the scale (`mat.ts`). */
export const MAT_SCALE_KEY = 'scanMat';
/** Scale source of AR captures: the phone's AR tracking works in meters. */
export const AR_SCALE_KEY = 'arTracking';

/**
 * The scale given by a reference of known size (the printed scan mat): its factor is used as
 * it is, and the tape values, if any, only check it. `spread` is then how far the farthest tape
 * value is from the reference (0.03: 3 %), for example when the mat was printed scaled.
 */
export function scaleFromReference(
  reference: { key: string; factor: number },
  samples: readonly ScaleSample[],
): ModelResult['scale'] {
  const off = samples.map((s) => Math.abs(s.meters / s.modelUnits / reference.factor - 1));
  return {
    status: 'ESTIMATED',
    factor: reference.factor,
    sources: [reference.key, ...samples.map((s) => s.key)],
    spread: Math.round(Math.max(0, ...off) * 1000) / 1000,
  };
}

/**
 * Centimeters as shown: to the millimeter below a meter (a small object's 4 cm and 3.5 cm differ
 * by an eighth), to the centimeter above, where millimeters are noise.
 */
const cm = (meters: number) => (meters < 1 ? Math.round(meters * 1000) / 10 : Math.round(meters * 100));

/** A dimension: the tape value if there is one, else the model's length scaled, else PENDING. */
export function dimension(tapeCm: number | null | undefined, modelUnits: number, factor: number | null): Dimension {
  if (tapeCm != null && tapeCm > 0) return { valueCm: tapeCm, status: 'MEASURED' };
  if (factor != null && modelUnits > 0) return { valueCm: cm(modelUnits * factor), status: 'ESTIMATED' };
  return { valueCm: null, status: 'PENDING' };
}

/** Pairs each tape value of an object with its matching size (length = longest horizontal side). */
export function objectScaleSamples(
  measures: readonly TapeMeasure[],
  ext: { long: number; short: number; height: number },
): ScaleSample[] {
  const pairs = [
    { key: 'objectLength', modelUnits: ext.long },
    { key: 'objectWidth', modelUnits: ext.short },
    { key: 'objectHeight', modelUnits: ext.height },
  ];
  return pairs.flatMap(({ key, modelUnits }) => {
    const cm = measures.find((m) => m.key === key)?.valueCm;
    return cm != null && cm > 0 && modelUnits > 0 ? [{ key, meters: cm / 100, modelUnits }] : [];
  });
}

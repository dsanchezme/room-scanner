import type { ModelResult } from '../../src/model-format';

/**
 * Scores engine runs against tape-measured truth, so a change to capture or processing counts as
 * an improvement only if it beats the numbers before it. Pure; `bench.ts` runs the engine on a
 * folder of captures and calls this.
 *
 * A dataset is a folder of `<name>.zip` captures, each with a `<name>.truth.json` next to it:
 * `{ "lengthCm": 412, "widthCm": 305, "heightCm": 251 }` (any of the three may be left out).
 */

export const DIMENSIONS = ['length', 'width', 'height'] as const;
export type DimensionKey = (typeof DIMENSIONS)[number];

export type Truth = Partial<Record<`${DimensionKey}Cm`, number>>;

export interface RunScore {
  name: string;
  /** Null when the engine failed; `error` then says why. */
  ok: boolean;
  error: string | null;
  photos: number;
  registered: number;
  /** Share of the photos placed in 3D (0–1). */
  registeredShare: number;
  /** Mean reprojection error of the sparse model's points, pixels; null if unknown. */
  reprojectionPx: number | null;
  /** Per dimension: the model's value, the truth and the signed error (share of the truth). */
  dimensions: Partial<Record<DimensionKey, { modelCm: number | null; truthCm: number; error: number | null }>>;
  scaleStatus: string | null;
  warnings: string[];
  seconds: number;
}

/** Reads a `<name>.truth.json` (untrusted): only positive, finite values are kept. */
export function parseTruth(raw: unknown): Truth {
  const truth: Truth = {};
  if (typeof raw !== 'object' || raw === null) return truth;
  for (const key of DIMENSIONS) {
    const v = (raw as Record<string, unknown>)[`${key}Cm`];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) truth[`${key}Cm`] = v;
  }
  return truth;
}

/**
 * Mean of the ERROR column of COLMAP's `points3D.txt` (each point's mean reprojection error,
 * pixels). Null when the file has no points.
 */
export function meanReprojectionError(points3dTxt: string): number | null {
  let sum = 0;
  let n = 0;
  for (const line of points3dTxt.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    // POINT3D_ID X Y Z R G B ERROR TRACK[]
    const error = Number(line.trim().split(/\s+/)[7]);
    if (Number.isFinite(error)) {
      sum += error;
      n++;
    }
  }
  return n ? sum / n : null;
}

export function scoreRun(input: {
  name: string;
  truth: Truth;
  result: ModelResult | null;
  photos: number;
  reprojectionPx: number | null;
  seconds: number;
  error?: string | null;
}): RunScore {
  const { result, truth } = input;
  const dimensions: RunScore['dimensions'] = {};
  for (const key of DIMENSIONS) {
    const truthCm = truth[`${key}Cm`];
    if (truthCm == null) continue;
    const modelCm = result?.dimensions[key].valueCm ?? null;
    dimensions[key] = { modelCm, truthCm, error: modelCm == null ? null : (modelCm - truthCm) / truthCm };
  }
  const registered = result?.stats.registered ?? 0;
  const photos = result?.stats.photos || input.photos;
  return {
    name: input.name,
    ok: !!result,
    error: result ? null : (input.error ?? 'failed'),
    photos,
    registered,
    registeredShare: photos ? registered / photos : 0,
    reprojectionPx: input.reprojectionPx,
    dimensions,
    scaleStatus: result?.scale.status ?? null,
    warnings: result?.warnings ?? [],
    seconds: input.seconds,
  };
}

export interface Summary {
  runs: number;
  failed: number;
  /** Mean share of photos placed over all runs (failed runs count as 0). */
  meanRegisteredShare: number;
  /** Mean and worst absolute dimension error (share) over every dimension with a truth and a value. */
  meanAbsError: number | null;
  maxAbsError: number | null;
  /** Dimensions with a truth but no value (the model did not give one). */
  missingDimensions: number;
}

export function summarize(scores: readonly RunScore[]): Summary {
  const errors: number[] = [];
  let missing = 0;
  for (const s of scores) {
    for (const d of Object.values(s.dimensions)) {
      if (d.error == null) missing++;
      else errors.push(Math.abs(d.error));
    }
  }
  return {
    runs: scores.length,
    failed: scores.filter((s) => !s.ok).length,
    meanRegisteredShare: scores.length ? scores.reduce((a, s) => a + s.registeredShare, 0) / scores.length : 0,
    meanAbsError: errors.length ? errors.reduce((a, e) => a + e, 0) / errors.length : null,
    maxAbsError: errors.length ? Math.max(...errors) : null,
    missingDimensions: missing,
  };
}

/** Limits a run must stay within (`checkLimits`): e.g. 3 % dimension error, 75 % of photos placed. */
export interface Limits {
  maxAbsError: number;
  minRegisteredShare: number;
}

/** What breaks the limits, as plain sentences; empty when the dataset passes. */
export function checkLimits(scores: readonly RunScore[], limits: Limits): string[] {
  const problems: string[] = [];
  for (const s of scores) {
    if (!s.ok) {
      problems.push(`${s.name}: failed (${s.error})`);
      continue;
    }
    if (s.registeredShare < limits.minRegisteredShare) {
      problems.push(`${s.name}: ${pct(s.registeredShare)} of photos placed, below ${pct(limits.minRegisteredShare)}`);
    }
    for (const [key, d] of Object.entries(s.dimensions)) {
      if (d.error == null) problems.push(`${s.name}: no ${key}`);
      else if (Math.abs(d.error) > limits.maxAbsError) {
        problems.push(`${s.name}: ${key} off by ${pct(Math.abs(d.error))}, above ${pct(limits.maxAbsError)}`);
      }
    }
  }
  return problems;
}

const pct = (v: number) => `${(v * 100).toFixed(1)} %`;
const cm = (v: number | null) => (v == null ? '–' : v.toFixed(1));

/** A Markdown report: one row per capture, then the summary. */
export function formatReport(scores: readonly RunScore[]): string {
  const rows = scores.map((s) => {
    const dims = DIMENSIONS.map((k) => {
      const d = s.dimensions[k];
      if (!d) return '–';
      return `${cm(d.modelCm)} / ${cm(d.truthCm)}${d.error == null ? '' : ` (${d.error >= 0 ? '+' : ''}${pct(d.error)})`}`;
    });
    const placed = s.ok ? `${s.registered}/${s.photos} (${pct(s.registeredShare)})` : `failed: ${s.error}`;
    const reproj = s.reprojectionPx == null ? '–' : s.reprojectionPx.toFixed(2);
    return `| ${s.name} | ${placed} | ${reproj} | ${dims.join(' | ')} | ${s.seconds.toFixed(0)} |`;
  });
  const sum = summarize(scores);
  return [
    '| Capture | Photos placed | Reprojection (px) | Length cm (model / tape) | Width cm | Height cm | Seconds |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    `Runs: ${sum.runs}, failed: ${sum.failed}. Photos placed: ${pct(sum.meanRegisteredShare)} on average.`,
    `Dimension error: mean ${sum.meanAbsError == null ? '–' : pct(sum.meanAbsError)}, worst ${
      sum.maxAbsError == null ? '–' : pct(sum.maxAbsError)
    }, missing ${sum.missingDimensions}.`,
    '',
  ].join('\n');
}

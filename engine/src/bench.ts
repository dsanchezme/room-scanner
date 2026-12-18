import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { readGlb } from '../../src/glb';
import { EXTRAS_KEY, parseModelResult, type ModelResult } from '../../src/model-format';
import { checkLimits, formatReport, meanReprojectionError, parseTruth, scoreRun, type RunScore } from './benchmark';
import { resolveConfig } from './config';
import { newJob } from './jobs';
import { createWork } from './process';
import { FileJobStore } from './store';

/**
 * Accuracy benchmark: runs the engine on every capture of a dataset folder and reports, for each,
 * the share of photos placed, the mean reprojection error and the error of each dimension
 * against the tape (`benchmark.ts`). Run with `npm run bench -- --dataset <folder>`; see
 * `docs/pc-engine.md`.
 *
 *   --dataset <dir>      captures (`<name>.zip`) with their `<name>.truth.json`
 *   --colmap <path>      COLMAP executable (default: `colmap` on the PATH)
 *   --openmvs <dir>      folder of the OpenMVS apps
 *   --gpu                use the GPU (default: CPU, slower but the same everywhere)
 *   --out <file>         also write the scores as JSON
 *   --max-error <share>  fail if a dimension is off by more than this (e.g. 0.03)
 *   --min-placed <share> fail if fewer photos than this share are placed (e.g. 0.75)
 *   --keep               keep each run's work folder
 */

/** Prints a line of the report (a command-line tool: its output is the point). */
const say = (text: string) => process.stdout.write(`${text}\n`);

const { values } = parseArgs({
  options: {
    dataset: { type: 'string' },
    colmap: { type: 'string', default: 'colmap' },
    openmvs: { type: 'string', default: '' },
    gpu: { type: 'boolean', default: false },
    out: { type: 'string' },
    'max-error': { type: 'string' },
    'min-placed': { type: 'string' },
    keep: { type: 'boolean', default: false },
  },
});

if (!values.dataset) {
  console.error('Usage: npm run bench -- --dataset <folder> [--colmap <path>] [--openmvs <dir>] [--out scores.json]');
  process.exit(2);
}

const dataset = values.dataset;
const work = mkdtempSync(join(tmpdir(), 'room-scanner-bench-'));
const config = {
  ...resolveConfig({}, { platform: process.platform, home: work }),
  colmap: values.colmap!,
  openmvs: values.openmvs!,
  openmvsCuda: null,
  dataDir: work,
  keepWork: true, // the sparse model is read after the run, then removed below
};
const store = new FileJobStore(work);
const run = createWork(config, store, values.gpu!);
const scores: RunScore[] = [];

for (const file of readdirSync(dataset)
  .filter((f) => f.endsWith('.zip'))
  .sort()) {
  const name = basename(file, '.zip');
  let truth = {};
  try {
    truth = parseTruth(JSON.parse(readFileSync(join(dataset, `${name}.truth.json`), 'utf8')));
  } catch {
    console.warn(`${name}: no readable ${name}.truth.json, only photos placed are scored`);
  }
  const job = newJob({ id: `bench-${name}`, roomId: name, roomName: name, source: 'inbox', archive: file });
  const dir = store.dir(job.id);
  rmSync(dir, { recursive: true, force: true });
  await store.save(job);
  writeFileSync(join(dir, 'capture.zip'), readFileSync(join(dataset, file)));
  const started = Date.now();
  let result: ModelResult | null = null;
  let error: string | null = null;
  let photos = 0;
  say(`${name}: processing…`);
  try {
    await run(job, new AbortController().signal, {
      update: (patch) => {
        if (patch.phase) say(`  ${patch.phase}`);
      },
    });
    const glb = readGlb(readFileSync(store.modelPath(job.id)));
    result = parseModelResult(glb.json.extras?.[EXTRAS_KEY]);
    photos = result?.stats.photos ?? 0;
  } catch (e) {
    error = e instanceof Error ? e.message.split('\n')[0] : String(e);
  }
  let reprojectionPx: number | null = null;
  try {
    reprojectionPx = meanReprojectionError(readFileSync(join(dir, 'sparse-text', 'points3D.txt'), 'utf8'));
  } catch {
    // No sparse model (the run failed early).
  }
  const score = scoreRun({
    name,
    truth,
    result,
    photos,
    reprojectionPx,
    seconds: (Date.now() - started) / 1000,
    error,
  });
  scores.push(score);
  say(formatReport([score]).split('\n')[2]);
  if (!values.keep) rmSync(dir, { recursive: true, force: true });
}

say(`\n${formatReport(scores)}`);
if (values.out) writeFileSync(values.out, JSON.stringify(scores, null, 2));
if (!values.keep) rmSync(work, { recursive: true, force: true });
else say(`Work kept in ${work}`);

if (values['max-error'] || values['min-placed']) {
  const problems = checkLimits(scores, {
    maxAbsError: Number(values['max-error'] ?? Infinity),
    minRegisteredShare: Number(values['min-placed'] ?? 0),
  });
  for (const p of problems) console.error(`FAIL ${p}`);
  process.exit(problems.length ? 1 : 0);
}

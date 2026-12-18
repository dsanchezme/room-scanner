// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Capture } from '../src/manifest';
import {
  DENSIFY_CONFIG,
  overallProgress,
  parseProgress,
  planSteps,
  sameCamera,
  STEP_IDS,
  workspace,
} from '../src/pipeline';

const capture = (over: Partial<Capture> = {}): Capture => ({
  version: 3,
  roomId: 'r1',
  roomName: 'Office',
  floor: '1',
  kind: 'room',
  matcher: 'exhaustive',
  pattern: 'sphere',
  measures: [],
  photos: Array.from({ length: 80 }, (_, i) => ({ file: `photos/${i}.jpg`, width: 3000, height: 4000 })),
  ...over,
});
const ws = workspace('/jobs/1');
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('planSteps', () => {
  it('runs COLMAP then OpenMVS in order', () => {
    const known = ['triangulate', 'adjust', 'align'];
    expect(planSteps(capture(), ws, true).map((s) => s.id)).toEqual(STEP_IDS.filter((id) => !known.includes(id)));
  });

  it('uses the GPU in COLMAP only when there is one', () => {
    const [gpuFeatures, gpuMatches] = planSteps(capture(), ws, true);
    const [cpuFeatures, cpuMatches] = planSteps(capture(), ws, false);
    expect(argAfter(gpuFeatures.args, '--FeatureExtraction.use_gpu')).toBe('1');
    expect(argAfter(gpuMatches.args, '--FeatureMatching.use_gpu')).toBe('1');
    expect(argAfter(cpuFeatures.args, '--FeatureExtraction.use_gpu')).toBe('0');
    expect(argAfter(cpuMatches.args, '--FeatureMatching.use_gpu')).toBe('0');
  });

  it('never passes a CUDA device to OpenMVS (its CPU build has no such option)', () => {
    for (const step of planSteps(capture(), ws, true)) expect(step.args).not.toContain('--cuda-device');
  });

  it('densifies with the looser view pairing written to the job folder', () => {
    const densify = planSteps(capture(), ws, false).find((s) => s.id === 'densify')!;
    expect(argAfter(densify.args, '--dense-config-file')).toBe('/jobs/1/densify.ini');
    expect(DENSIFY_CONFIG).toMatch(/^Max Angle = \d/m);
  });

  it('matches in sequence for walking captures and very large ones', () => {
    expect(planSteps(capture({ matcher: 'sequential' }), ws, false)[1].args[0]).toBe('sequential_matcher');
    const many = capture({
      photos: capture().photos.concat(
        capture().photos,
        capture().photos,
        capture().photos,
        capture().photos,
        capture().photos,
      ),
    });
    expect(planSteps(many, ws, false)[1].args[0]).toBe('sequential_matcher');
    expect(planSteps(capture(), ws, false)[1].args[0]).toBe('exhaustive_matcher');
  });

  it('shares one camera only when every photo has the same size', () => {
    expect(sameCamera(capture())).toBe(true);
    const mixed = capture({
      photos: [
        { file: 'photos/a.jpg', width: 3000, height: 4000 },
        { file: 'photos/b.jpg', width: 4000, height: 3000 },
      ],
    });
    expect(sameCamera(mixed)).toBe(false);
    expect(argAfter(planSteps(mixed, ws, false)[0].args, '--ImageReader.single_camera')).toBe('0');
  });

  it('exports a textured GLB', () => {
    const texture = planSteps(capture(), ws, false).at(-1)!;
    expect(argAfter(texture.args, '--export-type')).toBe('glb');
    expect(argAfter(texture.args, '--global-seam-leveling')).toBe('0');
    expect(argAfter(texture.args, '--local-seam-leveling')).toBe('0');
    expect(argAfter(texture.args, '-o')).toBe('/jobs/1/dense/scene_textured.glb');
  });
});

describe('progress', () => {
  const steps = planSteps(capture(), ws, false);

  it('adds up step weights to a whole', () => {
    expect(overallProgress(steps, 0, 0)).toBe(0);
    expect(overallProgress(steps, steps.length - 1, 1)).toBeCloseTo(1);
    expect(overallProgress(steps, 1, 0.5)).toBeGreaterThan(overallProgress(steps, 1, 0));
  });

  it.each([
    ['features', 'I1216 feature_extraction.cc:250] Processed file [20/80]', 0.25],
    ['matches', 'I1216 pairing.cc:213] Processing block [2/2, 1/2]', 0.5],
    ['mapper', 'incremental_pipeline.cc:537] Registering image #38 (num_reg_frames=40)', 0.5],
    ['densify', 'Estimated depth-maps 12 (25.0%)', 0.15],
    [
      'densify',
      'Estimated depth-maps 1 (1.14%, 7s, ETA 10m)...Estimated depth-maps 2 (2.27%, 15s, ETA 11m)',
      0.6 * 0.0227,
    ],
    ['densify', 'Geometric-consistent estimated depth-maps 9 (50.00%, 16s, ETA 2m)', 0.75],
    ['texture', 'Assigning best view to each face (40.0%)', 0.4],
    ['features', 'nothing here', null],
  ] as const)('%s: %s → %s', (step, line, expected) => {
    const value = parseProgress(step, line, 80);
    if (expected === null) expect(value).toBeNull();
    else expect(value).toBeCloseTo(expected);
  });
});

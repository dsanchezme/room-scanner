import type { Capture } from './manifest';

/**
 * The reconstruction pipeline as data: which tool runs with which arguments, in order. Pure, so
 * the exact command lines (and the GPU/CPU choice) are covered by unit tests; `runner.ts`
 * executes them.
 *
 *   COLMAP 4.1 (sparse):  features → matches → mapper → undistort → text model
 *   OpenMVS 2.4 (dense):  import → densify → mesh → texture (GLB)
 *
 * The GPU is used where present: COLMAP's SIFT and matching through `use_gpu`, and OpenMVS
 * through its CUDA build (`runner.ts` picks the build; the CPU build has no GPU options at all,
 * so no device flag is passed). With `gpu: false` every step runs on the CPU with the same
 * result, only slower.
 */

export type Tool = 'colmap' | 'openmvs';

export interface Step {
  id: StepId;
  tool: Tool;
  /** Executable: `colmap` or an OpenMVS app name (without `.exe`). */
  program: string;
  args: string[];
  /** Share of the total time, for the progress bar (weights add up to 1 over all steps). */
  weight: number;
}

export const STEP_IDS = [
  'features',
  'matches',
  'mapper',
  'undistort',
  'model',
  'import',
  'densify',
  'mesh',
  'texture',
] as const;
export type StepId = (typeof STEP_IDS)[number];

/** Relative step durations, from typical runs of a room (about 80 photos). */
const WEIGHTS: Record<StepId, number> = {
  features: 0.06,
  matches: 0.14,
  mapper: 0.18,
  undistort: 0.03,
  model: 0.01,
  import: 0.01,
  densify: 0.37,
  mesh: 0.1,
  texture: 0.1,
};

/** Above this many photos, matching every pair takes too long: neighbours in time are matched. */
export const EXHAUSTIVE_LIMIT = 400;
/** Longest image side used for features and dense matching; phone photos are ~4000 px. */
export const MAX_IMAGE_SIZE = 3200;
export const DENSE_MAX_SIZE = 2560;
/** Texture atlas size: 4096 keeps the model light enough for a phone. */
export const MAX_TEXTURE_SIZE = 4096;
/** Mesh decimation (0–1]: half the faces is still detailed for a room and halves the file. */
export const MESH_DECIMATE = 0.5;

/**
 * OpenMVS densify settings that differ from its defaults (a partial file is honored; the rest
 * keep their defaults). The app photographs each place as a 360° sphere, so photos from one place
 * share no baseline and the floor and ceiling are seen from other places at steep, very different
 * angles. OpenMVS's default view pairing then leaves about a third of the photos without a partner
 * and the floor nearly empty; accepting wider angles and smaller overlaps pairs most of them
 * (tested on a synthetic room: 25 % more depth maps). Fusion still needs two agreeing views.
 */
export const DENSIFY_CONFIG = [
  'Min Angle = 2.0',
  'Max Angle = 85.0',
  'Min Area = 0.01',
  'View Min Score = 1.0',
  'View Min Score Ratio = 0.01',
  '',
].join('\n');

export interface Workspace {
  /** Folder with the photos, named as in the manifest without `photos/`. */
  images: string;
  /** COLMAP masks (`<photo name>.png`, white = use), for captures that need them (`usesMasks`). */
  masks: string;
  database: string;
  sparse: string;
  /** Text copy of the sparse model, read by the analysis. */
  sparseText: string;
  dense: string;
  /** OpenMVS densify settings, `DENSIFY_CONFIG` (written before the densify step). */
  denseConfig: string;
}

/** Paths inside a job folder (POSIX joins are fine: Windows accepts forward slashes). */
export function workspace(jobDir: string): Workspace {
  return {
    images: `${jobDir}/images`,
    masks: `${jobDir}/masks`,
    database: `${jobDir}/database.db`,
    sparse: `${jobDir}/sparse`,
    sparseText: `${jobDir}/sparse-text`,
    dense: `${jobDir}/dense`,
    denseConfig: `${jobDir}/densify.ini`,
  };
}

/** Whether COLMAP must see only the object: a small object turned in the hand (pattern `hand`). */
export const usesMasks = (capture: Pick<Capture, 'pattern'>) => capture.pattern === 'hand';

/** All photos share one camera only if they have the same size (portrait and landscape differ). */
export function sameCamera(capture: Capture): boolean {
  const sizes = new Set(capture.photos.map((p) => `${p.width}x${p.height}`));
  return sizes.size === 1 && !sizes.has('0x0');
}

export function planSteps(capture: Capture, ws: Workspace, gpu: boolean): Step[] {
  const flag = gpu ? '1' : '0';
  const sequential = capture.matcher === 'sequential' || capture.photos.length > EXHAUSTIVE_LIMIT;
  const steps: Omit<Step, 'weight'>[] = [
    {
      id: 'features',
      tool: 'colmap',
      program: 'colmap',
      args: [
        'feature_extractor',
        ...['--database_path', ws.database, '--image_path', ws.images],
        ...['--ImageReader.camera_model', 'SIMPLE_RADIAL'],
        // An object turned in the hand: the still background would say the camera never moved,
        // so features come from the object only (`<photo>.png` masks, written by `process.ts`).
        ...(usesMasks(capture) ? ['--ImageReader.mask_path', ws.masks] : []),
        ...['--ImageReader.single_camera', sameCamera(capture) ? '1' : '0'],
        ...['--FeatureExtraction.use_gpu', flag],
        ...['--FeatureExtraction.max_image_size', String(MAX_IMAGE_SIZE)],
        ...['--SiftExtraction.max_num_features', '8192'],
      ],
    },
    {
      id: 'matches',
      tool: 'colmap',
      program: 'colmap',
      args: sequential
        ? [
            'sequential_matcher',
            ...['--database_path', ws.database],
            ...['--FeatureMatching.use_gpu', flag],
            ...['--SequentialMatching.overlap', '20'],
            ...['--SequentialMatching.loop_detection', '0'],
          ]
        : ['exhaustive_matcher', ...['--database_path', ws.database], ...['--FeatureMatching.use_gpu', flag]],
    },
    {
      id: 'mapper',
      tool: 'colmap',
      program: 'colmap',
      args: [
        'mapper',
        ...['--database_path', ws.database, '--image_path', ws.images, '--output_path', ws.sparse],
        ...['--Mapper.multiple_models', '0'],
      ],
    },
    {
      id: 'undistort',
      tool: 'colmap',
      program: 'colmap',
      args: [
        'image_undistorter',
        ...['--image_path', ws.images, '--input_path', `${ws.sparse}/0`, '--output_path', ws.dense],
        ...['--output_type', 'COLMAP', '--max_image_size', String(DENSE_MAX_SIZE)],
      ],
    },
    {
      id: 'model',
      tool: 'colmap',
      program: 'colmap',
      args: [
        'model_converter',
        '--input_path',
        `${ws.sparse}/0`,
        '--output_path',
        ws.sparseText,
        '--output_type',
        'TXT',
      ],
    },
    {
      id: 'import',
      tool: 'openmvs',
      program: 'InterfaceCOLMAP',
      args: ['-w', ws.dense, '-i', ws.dense, '-o', `${ws.dense}/scene.mvs`, '-v', '2'],
    },
    {
      id: 'densify',
      tool: 'openmvs',
      program: 'DensifyPointCloud',
      args: [
        ...['-w', ws.dense, '-i', `${ws.dense}/scene.mvs`, '-o', `${ws.dense}/scene_dense.mvs`],
        ...['--resolution-level', '1', '--max-resolution', String(DENSE_MAX_SIZE)],
        ...['--dense-config-file', ws.denseConfig],
        ...['-v', '2'],
      ],
    },
    {
      id: 'mesh',
      tool: 'openmvs',
      program: 'ReconstructMesh',
      args: [
        ...['-w', ws.dense, '-i', `${ws.dense}/scene_dense.mvs`, '-o', `${ws.dense}/scene_mesh.ply`],
        ...['--decimate', String(MESH_DECIMATE), '-v', '2'],
      ],
    },
    {
      id: 'texture',
      tool: 'openmvs',
      program: 'TextureMesh',
      args: [
        ...['-w', ws.dense, '-i', `${ws.dense}/scene_dense.mvs`, '-m', `${ws.dense}/scene_mesh.ply`],
        ...['-o', `${ws.dense}/scene_textured.glb`, '--export-type', 'glb'],
        ...['--max-texture-size', String(MAX_TEXTURE_SIZE)],
        // Seam leveling painted most of each texture patch black in our tests (OpenMVS 2.4.0):
        // visible seams are better than missing colors.
        ...['--global-seam-leveling', '0', '--local-seam-leveling', '0'],
        ...['-v', '2'],
      ],
    },
  ];
  return steps.map((s) => ({ ...s, weight: WEIGHTS[s.id] }));
}

/** Overall progress (0–1) while step `index` is `fraction` done. */
export function overallProgress(steps: readonly Step[], index: number, fraction: number): number {
  const total = steps.reduce((sum, s) => sum + s.weight, 0) || 1;
  const before = steps.slice(0, index).reduce((sum, s) => sum + s.weight, 0);
  const current = steps[index]?.weight ?? 0;
  return Math.min(1, (before + current * Math.min(1, Math.max(0, fraction))) / total);
}

/**
 * Progress inside a step, read from the tool's log lines; null when a line says nothing about
 * it. COLMAP 4 prints e.g. `Processed file [12/80]`, `Processing block [2/3, 1/3]` and
 * `Registering image #12 (num_reg_frames=13)`; OpenMVS prints percentages like `(15.4%)`.
 */
export function parseProgress(step: StepId, line: string, photos: number): number | null {
  if (step === 'matches') {
    const block = line.match(/block \[(\d+)\/(\d+), (\d+)\/(\d+)\]/);
    if (block) {
      const [a, b, c, d] = block.slice(1).map(Number);
      return b > 0 && d > 0 ? ((a - 1) * d + (c - 1)) / (b * d) : null;
    }
  }
  const bracket = line.match(/\[(\d+)\/(\d+)\]/);
  if ((step === 'features' || step === 'undistort') && bracket) {
    const total = Number(bracket[2]);
    return total > 0 ? Number(bracket[1]) / total : null;
  }
  if (step === 'mapper') {
    const reg = line.match(/Registering image #\d+ \((?:num_reg_frames=)?(\d+)\)/);
    if (reg && photos > 0) return Math.min(1, Number(reg[1]) / photos);
  }
  if (step === 'densify') {
    // Three passes over all photos: depth maps (most of the time), a consistency pass, fusion.
    const pass = [
      ...line.matchAll(/(Geometric-consistent estimated|Estimated|Filtered|Fused) depth-maps \d+ \((\d+(?:\.\d+)?)%/g),
    ].at(-1);
    if (pass) {
      const pct = Math.min(1, Number(pass[2]) / 100);
      if (pass[1] === 'Estimated') return 0.6 * pct;
      if (pass[1] === 'Geometric-consistent estimated') return 0.6 + 0.3 * pct;
      return 0.9 + 0.1 * pct;
    }
  }
  if (step === 'densify' || step === 'mesh' || step === 'texture') {
    // OpenMVS may print many updates on one line: the last one is the current state.
    const pct = [...line.matchAll(/\((\d+(?:\.\d+)?)%/g)].at(-1);
    if (pct) return Math.min(1, Number(pct[1]) / 100);
  }
  return null;
}

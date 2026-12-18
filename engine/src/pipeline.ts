import type { Capture } from './manifest';
import { sharedLens } from '../../src/photo-camera';

/**
 * The reconstruction pipeline as data: which tool runs with which arguments, in order. Pure, so
 * the exact command lines (and the GPU/CPU choice) are covered by unit tests; `runner.ts`
 * executes them.
 *
 *   COLMAP 4.1 (sparse):  features → matches → mapper → [align] → undistort → text model
 *   OpenMVS 2.4 (dense):  import → densify → mesh → texture (GLB)
 *
 * When the capture knows its cameras (AR tracking or the scan mat, manifest v5), COLMAP is told
 * instead of guessing (`placementOf`):
 *   - The lens is given (focal lengths, principal point) rather than guessed from the photo size.
 *   - Known poses: with a camera for (nearly) every photo and one lens, COLMAP does not search
 *     for the photos at all. It triangulates the matched points from the known cameras
 *     (`point_triangulator`), then refines poses and points together (`bundle_adjuster`), so a
 *     photo of a plain object with few matches is still placed.
 *   - Alignment: with three or more known cameras, the model is then moved, turned and scaled onto
 *     them (`model_aligner`, robust: cameras that disagree are outvoted). The model comes out in
 *     meters with Y up, so scale no longer depends on the tape.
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
  /** A step that may fail without failing the job (the model is then used as it is). */
  optional?: boolean;
}

export const STEP_IDS = [
  'features',
  'matches',
  'mapper',
  'triangulate',
  'adjust',
  'align',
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
  triangulate: 0.06,
  adjust: 0.04,
  align: 0.01,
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
  /** The known cameras as a COLMAP text model (`knownModel`), for `point_triangulator`. */
  known: string;
  /** Known camera centers, one `name x y z` line per photo (`alignmentReferences`), for `model_aligner`. */
  references: string;
  /** OpenMVS masks (`<photo stem>.mask.png`, black = ignore), for captures that need them (`usesMasks`). */
  denseMasks: string;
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
    known: `${jobDir}/known`,
    references: `${jobDir}/references.txt`,
    denseMasks: `${jobDir}/dense-masks`,
  };
}

/** Whether COLMAP must see only the object: a small object turned in the hand (pattern `hand`). */
export const usesMasks = (capture: Pick<Capture, 'pattern'>) => capture.pattern === 'hand';

/** All photos share one camera only if they have the same size (portrait and landscape differ). */
export function sameCamera(capture: Capture): boolean {
  const sizes = new Set(capture.photos.map((p) => `${p.width}x${p.height}`));
  return sizes.size === 1 && !sizes.has('0x0');
}

/** Below this share of photos with a known camera, COLMAP places the photos itself (then aligns). */
export const MIN_KNOWN_SHARE = 0.8;
/** Fewest known cameras to triangulate from, or to align to (a similarity needs three points). */
export const MIN_KNOWN_CAMERAS = 3;

/** One lens for all photos, in pixels. */
export type Lens = NonNullable<ReturnType<typeof sharedLens>>;

export interface Placement {
  /** The lens every photo shares, when the capture knows it; null: COLMAP guesses it. */
  lens: Lens | null;
  /** Triangulate from the known poses instead of searching for them (`point_triangulator`). */
  knownPoses: boolean;
  /** Align the model to the known camera centers afterwards (`model_aligner`). */
  align: boolean;
}

/** How the photos of a capture are placed in 3D: see the module comment. */
export function placementOf(capture: Capture): Placement {
  const known = capture.photos.filter((p) => p.camera).length;
  // A photo turned in the hand moves the object, not the camera: its pose (if any) does not hold for the object.
  if (usesMasks(capture) || known < MIN_KNOWN_CAMERAS) return { lens: null, knownPoses: false, align: false };
  const lens = sharedLens(capture.photos.map((p) => ({ width: p.width, height: p.height, camera: p.camera ?? null })));
  return {
    lens,
    knownPoses: !!lens && known >= capture.photos.length * MIN_KNOWN_SHARE,
    align: true,
  };
}

/**
 * The largest disagreement (meters) between a known camera center and where the aligned model
 * puts it, for that camera to count in the alignment: 5 % of how far apart the cameras are, at
 * least 2 cm (a small object) and at most 50 cm (a big room).
 */
export function alignmentMaxError(centers: readonly (readonly [number, number, number])[]): number {
  let spread = 0;
  for (let i = 0; i < centers.length; i++) {
    for (let j = i + 1; j < centers.length; j++) {
      const [a, b] = [centers[i], centers[j]];
      spread = Math.max(spread, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
  }
  return Math.round(Math.min(0.5, Math.max(0.02, 0.05 * spread)) * 1000) / 1000;
}

const fmt = (v: number) => String(Math.round(v * 1e6) / 1e6);

export function planSteps(capture: Capture, ws: Workspace, gpu: boolean): Step[] {
  const flag = gpu ? '1' : '0';
  const sequential = capture.matcher === 'sequential' || capture.photos.length > EXHAUSTIVE_LIMIT;
  const placement = placementOf(capture);
  const { lens } = placement;
  // Known poses come with no lens distortion (a pinhole, as AR and the mat model it); otherwise
  // the known lens is only where COLMAP starts, and its distortion is still estimated.
  const camera = !lens
    ? ['--ImageReader.camera_model', 'SIMPLE_RADIAL']
    : placement.knownPoses
      ? [
          '--ImageReader.camera_model',
          'PINHOLE',
          '--ImageReader.camera_params',
          [lens.fx, lens.fy, lens.cx, lens.cy].map(fmt).join(','),
        ]
      : [
          ...['--ImageReader.camera_model', 'SIMPLE_RADIAL'],
          ...['--ImageReader.camera_params', [(lens.fx + lens.fy) / 2, lens.cx, lens.cy, 0].map(fmt).join(',')],
        ];
  const centers = capture.photos.flatMap((p) => (p.camera ? [p.camera.center] : []));
  const place: Omit<Step, 'weight'>[] = placement.knownPoses
    ? [
        {
          id: 'triangulate',
          tool: 'colmap',
          program: 'colmap',
          args: [
            'point_triangulator',
            ...['--database_path', ws.database, '--image_path', ws.images],
            ...['--input_path', ws.known, '--output_path', `${ws.sparse}/0`],
          ],
        },
        {
          id: 'adjust',
          tool: 'colmap',
          program: 'colmap',
          args: [
            'bundle_adjuster',
            ...['--input_path', `${ws.sparse}/0`, '--output_path', `${ws.sparse}/0`],
            // The lens is known: only where the cameras are and the points move. Holding the
            // poses too keeps the phone's noise (a centimeter, half a degree), and the dense step,
            // which needs poses that agree to a fraction of a pixel, then loses the walls.
            ...['--BundleAdjustment.refine_focal_length', '0'],
            ...['--BundleAdjustment.refine_principal_point', '0'],
            ...['--BundleAdjustment.refine_extra_params', '0'],
          ],
        },
      ]
    : [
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
      ];
  if (placement.align) {
    place.push({
      id: 'align',
      tool: 'colmap',
      program: 'colmap',
      optional: true,
      args: [
        'model_aligner',
        ...['--input_path', `${ws.sparse}/0`, '--output_path', `${ws.sparse}/0`],
        ...['--ref_images_path', ws.references, '--ref_is_gps', '0', '--alignment_type', 'custom'],
        ...['--min_common_images', String(MIN_KNOWN_CAMERAS)],
        ...['--alignment_max_error', String(alignmentMaxError(centers))],
      ],
    });
  }
  const steps: Omit<Step, 'weight'>[] = [
    {
      id: 'features',
      tool: 'colmap',
      program: 'colmap',
      args: [
        'feature_extractor',
        ...['--database_path', ws.database, '--image_path', ws.images],
        ...camera,
        // An object turned in the hand: the still background would say the camera never moved,
        // so features come from the object only (`<photo>.png` masks, written by `process.ts`).
        ...(usesMasks(capture) ? ['--ImageReader.mask_path', ws.masks] : []),
        ...['--ImageReader.single_camera', lens || sameCamera(capture) ? '1' : '0'],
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
    ...place,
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
        // An object turned in the hand: depth only where the object is (`.mask.png`, black = ignore),
        // so the still background does not smear round it.
        ...(usesMasks(capture) ? ['--mask-path', ws.denseMasks, '--ignore-mask-label', '0'] : []),
        // OpenMVS guesses a region of interest from where the cameras look, which suits cameras
        // round an object; in a space they look outward, and the guess cuts the walls, floor and
        // ceiling off the cloud.
        ...(capture.kind === 'object' ? [] : ['--estimate-roi', '0', '--crop-to-roi', '0']),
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
  if (step === 'triangulate') {
    const reg = line.match(/Triangulating image #\d+ \((\d+)\)/);
    if (reg && photos > 0) return Math.min(1, Number(reg[1]) / photos);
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

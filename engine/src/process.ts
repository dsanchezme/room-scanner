import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { analyze, type Analysis } from './analysis';
import { analyzeHandObject, analyzeObject, insideCrop, type ObjectCrop } from './object-analysis';
import { openCapture } from './archive';
import { parseImagesTxt, type CameraPose } from './colmap';
import type { EngineConfig } from './config';
import { cropTriangles, embedResources, placeModel, readGlb, writeGlb } from '../../src/glb';
import { JobError, type Work } from './jobs';
import { ManifestError } from './manifest';
import { readImageIds } from './colmap-db';
import { alignmentReferences, knownModel } from './known-model';
import {
  DENSIFY_CONFIG,
  overallProgress,
  parseProgress,
  placementOf,
  planSteps,
  usesMasks,
  workspace,
} from './pipeline';
import { parsePly } from './ply';
import { parseCamerasTxt, SilhouetteFilter, targetDirection, type SilhouetteView } from './silhouette';
import { decodeMaskPng, encodeMaskPng } from '../../src/png';
import { resizeMask } from '../../src/segment';
import { scaleFromCenters } from '../../src/mat';
import { AR_SCALE_KEY, MAT_SCALE_KEY } from '../../src/scale';
import type { Capture } from './manifest';
import { candidates, runProgram } from './runner';
import type { FileJobStore } from './store';
import { ENGINE_VERSION } from './version';
import { EXTRAS_KEY, MODEL_FORMAT_VERSION, type ModelResult } from '../../src/model-format';

/**
 * The work of one job: unpack the capture, run the pipeline, measure the result and write
 * `model.glb` (the textured model in room coordinates, with the `ModelResult` inside). A scanned
 * object (`kind: 'object'`) is measured by `analyzeObject` and cut out of its surroundings; when
 * the user chose it by tapping it, its outline in each photo picks it out (`silhouette.ts`).
 */

/** Below this share of photos placed in 3D, the model is likely incomplete: warn the user. */
const MIN_REGISTERED_SHARE = 0.6;

export function createWork(config: EngineConfig, store: FileJobStore, gpu: boolean): Work {
  return async (job, signal, report) => {
    const dir = store.dir(job.id);
    const log = createWriteStream(join(dir, 'engine.log'), { flags: 'a' });
    const say = (line: string) => log.write(`${new Date().toISOString()} ${line}\n`);
    try {
      report.update({ phase: 'prepare', progress: 0, gpu });
      say(`Job ${job.id} (${job.roomName || job.roomId}), ${gpu ? 'GPU' : 'CPU'}, engine ${ENGINE_VERSION}`);
      const archive = await readFile(join(dir, 'capture.zip'));
      let opened: ReturnType<typeof openCapture>;
      try {
        opened = openCapture(archive);
      } catch (error) {
        if (error instanceof ManifestError) throw new JobError('badArchive', error.message);
        throw error;
      }
      const { capture, photos, masks } = opened;
      const ws = workspace(dir);
      await mkdir(ws.images, { recursive: true });
      for (const [name, bytes] of photos) await writeFile(join(ws.images, name), bytes);
      if (usesMasks(capture)) {
        await mkdir(ws.masks, { recursive: true });
        const written = await writeColmapMasks(capture, masks, (name, png) => writeFile(join(ws.masks, name), png));
        say(`Object turned in the hand: ${written} of ${capture.photos.length} photos have the object's outline`);
        if (written < 3) throw new JobError('badArchive', "Too few photos with the object's outline");
      }
      await mkdir(join(ws.sparse, '0'), { recursive: true });
      await mkdir(ws.sparseText, { recursive: true });
      await writeFile(ws.denseConfig, DENSIFY_CONFIG);
      const placement = placementOf(capture);
      if (placement.align) await writeFile(ws.references, alignmentReferences(capture));
      const known = capture.photos.filter((p) => p.camera).length;
      say(
        placement.knownPoses
          ? `Known cameras for ${known} of ${capture.photos.length} photos: triangulating from them`
          : placement.align
            ? `Known cameras for ${known} of ${capture.photos.length} photos: aligning to them after COLMAP`
            : 'No known cameras: COLMAP places the photos',
      );
      if (usesMasks(capture)) {
        await mkdir(ws.denseMasks, { recursive: true });
        await writeDenseMasks(capture, masks, (name, png) => writeFile(join(ws.denseMasks, name), png));
      }

      const steps = planSteps(capture, ws, gpu);
      for (const [index, step] of steps.entries()) {
        if (signal.aborted) throw new JobError('internal', 'Cancelled');
        report.update({ phase: step.id, progress: overallProgress(steps, index, 0) });
        say(`Step ${step.id}`);
        if (step.id === 'triangulate' && placement.lens) {
          // The known cameras, under the ids COLMAP gave the photos when it read them.
          const model = knownModel(capture, placement.lens, readImageIds(ws.database));
          await mkdir(ws.known, { recursive: true });
          await writeFile(join(ws.known, 'cameras.txt'), model.cameras);
          await writeFile(join(ws.known, 'images.txt'), model.images);
          await writeFile(join(ws.known, 'points3D.txt'), model.points);
        }
        const tries = candidates(step, config, gpu);
        let best = 0; // tools restart their counters in sub-stages: never move the bar back
        let skipped = false;
        for (const [attempt, executable] of tries.entries()) {
          try {
            await runProgram(executable, step.args, {
              cwd: dir,
              signal,
              libraryDirs: step.tool === 'colmap' ? [] : [config.openmvs],
              onLine: (line) => {
                log.write(`  ${line}\n`);
                const fraction = parseProgress(step.id, line, capture.photos.length);
                if (fraction == null || fraction <= best) return;
                best = fraction;
                report.update({ progress: overallProgress(steps, index, fraction) });
              },
            });
            break;
          } catch (error) {
            if (step.optional && !signal.aborted && attempt === tries.length - 1) {
              say(`Step ${step.id} failed, going on without it: ${(error as Error).message.split('\n')[0]}`);
              skipped = true;
              break;
            }
            if (signal.aborted || attempt === tries.length - 1) throw error;
            say(`${executable} failed, trying the next build: ${(error as Error).message.split('\n')[0]}`);
          }
        }
        if (step.id === 'align' && !skipped) say('Model aligned to the known cameras: meters, Y up');
        if (
          (step.id === 'mapper' || step.id === 'triangulate') &&
          !existsSync(join(ws.sparse, '0', 'images.bin')) &&
          !existsSync(join(ws.sparse, '0', 'images.txt'))
        ) {
          throw new JobError('reconstructionFailed', 'COLMAP could not place the photos in 3D');
        }
      }

      report.update({ phase: 'analyze', progress: 0.99 });
      say('Measuring the model');
      const cameras = parseImagesTxt(await readFile(join(ws.sparseText, 'images.txt'), 'utf8'));
      if (cameras.length < 3) throw new JobError('reconstructionFailed', `Only ${cameras.length} photos placed`);
      const cloud = parsePly(await readFile(join(ws.dense, 'scene_dense.ply')));
      let crop: ObjectCrop | null = null;
      let analysis: Analysis;
      let silhouette: SilhouetteFilter | null = null;
      if (capture.kind === 'object') {
        const chosen = chosenObject(
          capture,
          cameras,
          masks,
          await readFile(join(ws.sparseText, 'cameras.txt'), 'utf8').catch(() => ''),
        );
        if (chosen.views.length) say(`Using the chosen object's outline in ${chosen.views.length} photos`);
        silhouette = chosen.views.length >= 3 ? new SilhouetteFilter(chosen.views) : null;
        const object = usesMasks(capture)
          ? analyzeHandObject({
              // Only the object turned with the cameras; the rest of the cloud is the still background.
              points: silhouette ? keepPoints(cloud.positions, (p) => silhouette!.keeps(p)) : cloud.positions,
              cameras,
              measures: capture.measures,
              uprightCameras: firstTurn(capture, cameras),
            })
          : analyzeObject({
              points: cloud.positions,
              cameras,
              measures: capture.measures,
              targets: chosen.targets,
              matFactor: matScale(capture, cameras),
              scaleKey: capture.pattern === 'mat' ? MAT_SCALE_KEY : AR_SCALE_KEY,
            });
        crop = object.crop;
        analysis = object;
      } else {
        // A room walked round with AR tracking is scaled by it; tape values then only check it.
        const factor = matScale(capture, cameras);
        analysis = analyze({
          points: cloud.positions,
          cameras,
          kind: capture.kind,
          measures: capture.measures,
          reference: factor != null ? { key: AR_SCALE_KEY, factor } : null,
        });
      }
      if (analysis.planeFit) {
        say(
          `Measured between ${analysis.planeFit.planes} of 6 planes, fit within ${analysis.planeFit.rmsCm.toFixed(1)} cm`,
        );
      }
      const warnings = [...analysis.warnings];
      if (cameras.length < capture.photos.length * MIN_REGISTERED_SHARE) warnings.unshift('fewRegistered');
      const result: ModelResult = {
        version: MODEL_FORMAT_VERSION,
        app: 'room-scanner',
        roomId: capture.roomId,
        roomName: capture.roomName,
        floor: capture.floor,
        kind: capture.kind,
        createdAt: new Date().toISOString(),
        engine: { version: ENGINE_VERSION, gpu },
        scale: analysis.scale,
        dimensions: analysis.dimensions,
        outline: analysis.outline,
        objects: analysis.objects,
        walls: [],
        openings: [],
        stats: { photos: capture.photos.length, registered: cameras.length, points: cloud.total },
        warnings,
      };
      // OpenMVS writes the texture atlases as PNG files next to the GLB: pack them inside.
      let glb = embedResources(readGlb(await readFile(join(ws.dense, 'scene_textured.glb'))), (uri) =>
        readFileSync(join(ws.dense, basename(uri))),
      );
      // The mesh is in reconstruction coordinates, like the points the crop was measured on.
      if (crop) {
        const box = crop;
        const outline = silhouette;
        glb = cropTriangles(glb, (x, y, z) => insideCrop(box, x, y, z) && (!outline || outline.keeps([x, y, z])));
        say('Cut the object out of its surroundings');
      }
      const placed = placeModel(
        glb,
        analysis.matrix,
        { [EXTRAS_KEY]: result },
        `Room Scanner engine ${ENGINE_VERSION}`,
      );
      await writeFile(store.modelPath(job.id), writeGlb(placed));
      say(`Done: ${cameras.length}/${capture.photos.length} photos placed, scale ${result.scale.status}`);
      if (!config.keepWork) await store.clean(job.id);
    } catch (error) {
      say(`Failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    } finally {
      log.end();
    }
  };
}

/**
 * What the capture says about the object the user chose: for each placed camera, the direction
 * to the object's center in its photo, and the photos' outlines of it. Photos without them (an
 * older app, a mask that cannot be read) are simply left out.
 */
export function chosenObject(
  capture: Capture,
  cameras: readonly CameraPose[],
  masks: ReadonlyMap<string, Uint8Array>,
  camerasTxt: string,
): { targets: (ReturnType<typeof targetDirection> | null)[]; views: SilhouetteView[] } {
  const intrinsics = parseCamerasTxt(camerasTxt);
  const byName = new Map(capture.photos.map((p) => [p.file.slice('photos/'.length), p]));
  const views: SilhouetteView[] = [];
  const targets = cameras.map((pose) => {
    const cam = intrinsics.get(pose.cameraId);
    const photo = byName.get(pose.name);
    if (!cam || !photo) return null;
    const bytes = masks.get(pose.name);
    if (bytes) {
      try {
        views.push({ pose, cam, mask: decodeMaskPng(bytes) });
      } catch {
        // An unreadable outline: this photo just does not vote.
      }
    }
    return photo.target ? targetDirection(pose, cam, photo.target) : null;
  });
  return { targets, views };
}

/**
 * Writes COLMAP's masks for an object turned in the hand: for each photo with an outline, a PNG
 * named `<photo name>.png` at the photo's own size (COLMAP ignores black pixels). Returns how
 * many were written; photos without a readable outline get none.
 */
export async function writeColmapMasks(
  capture: Capture,
  masks: ReadonlyMap<string, Uint8Array>,
  write: (name: string, png: Uint8Array) => Promise<void>,
): Promise<number> {
  let written = 0;
  for (const photo of capture.photos) {
    const name = photo.file.slice('photos/'.length);
    const bytes = masks.get(name);
    if (!bytes || !photo.width || !photo.height) continue;
    let mask;
    try {
      mask = decodeMaskPng(bytes);
    } catch {
      continue;
    }
    await write(`${name}.png`, encodeMaskPng(resizeMask(mask, photo.width, photo.height)));
    written++;
  }
  return written;
}

/**
 * Writes OpenMVS's masks for an object turned in the hand: `<photo stem>.mask.png` for every photo
 * (OpenMVS needs one for each), black where depth must be ignored. A photo without a readable
 * outline gets an all-white mask: nothing of it is ignored.
 */
export async function writeDenseMasks(
  capture: Capture,
  masks: ReadonlyMap<string, Uint8Array>,
  write: (name: string, png: Uint8Array) => Promise<void>,
): Promise<number> {
  let written = 0;
  for (const photo of capture.photos) {
    const name = photo.file.slice('photos/'.length);
    const stem = name.replace(/\.[^.]+$/, '');
    const bytes = masks.get(name);
    let png: Uint8Array | null = null;
    if (bytes && photo.width && photo.height) {
      try {
        png = encodeMaskPng(resizeMask(decodeMaskPng(bytes), photo.width, photo.height));
        written++;
      } catch {
        png = null;
      }
    }
    await write(`${stem}.mask.png`, png ?? encodeMaskPng({ width: 8, height: 8, data: new Uint8Array(64).fill(1) }));
  }
  return written;
}

/**
 * For a capture placed by the scan mat or AR tracking (an object on the mat or walked round, a
 * room walked round), meters per unit of COLMAP's model: where the mat (or AR) and COLMAP each
 * put the same cameras (`scaleFromCenters`). About 1 once the model is aligned to them. Null for
 * other captures, or when too few photos have both.
 */
export function matScale(capture: Capture, cameras: readonly CameraPose[]): number | null {
  if (capture.pattern !== 'mat' && capture.pattern !== 'ar' && capture.pattern !== 'walk') return null;
  const byName = new Map(capture.photos.map((p) => [p.file.slice('photos/'.length), p]));
  const pairs = cameras.flatMap((pose) => {
    const photo = byName.get(pose.name);
    const center = photo?.camera?.center ?? (capture.pattern === 'mat' ? photo?.mat?.center : photo?.ar?.center);
    return center ? [{ model: pose.center, mat: center }] : [];
  });
  return scaleFromCenters(pairs);
}

/** The cameras of the photos of the first turn (`spot` 0). */
export function firstTurn(capture: Capture, cameras: readonly CameraPose[]): CameraPose[] {
  const first = new Set(capture.photos.filter((p) => (p.spot ?? 0) === 0).map((p) => p.file.slice('photos/'.length)));
  return cameras.filter((c) => first.has(c.name));
}

/** The points (x, y, z triples) that pass `keep`. */
export function keepPoints(points: Float32Array, keep: (p: [number, number, number]) => boolean): Float32Array {
  const out: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const p: [number, number, number] = [points[i], points[i + 1], points[i + 2]];
    if (keep(p)) out.push(...p);
  }
  return Float32Array.from(out);
}

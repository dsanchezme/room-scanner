import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { analyze, type Analysis } from './analysis';
import { analyzeObject, insideCrop, type ObjectCrop } from './object-analysis';
import { openCapture } from './archive';
import { parseImagesTxt } from './colmap';
import type { EngineConfig } from './config';
import { cropTriangles, embedResources, placeModel, readGlb, writeGlb } from '../../src/glb';
import { JobError, type Work } from './jobs';
import { ManifestError } from './manifest';
import { DENSIFY_CONFIG, overallProgress, parseProgress, planSteps, workspace } from './pipeline';
import { parsePly } from './ply';
import { candidates, runProgram } from './runner';
import type { FileJobStore } from './store';
import { ENGINE_VERSION } from './version';
import { EXTRAS_KEY, MODEL_FORMAT_VERSION, type ModelResult } from '../../src/model-format';

/**
 * The work of one job: unpack the capture, run the pipeline, measure the result and write
 * `model.glb` (the textured model in room coordinates, with the `ModelResult` inside). A scanned
 * object (`kind: 'object'`) is measured by `analyzeObject` and cut out of its surroundings.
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
      const { capture, photos } = opened;
      const ws = workspace(dir);
      await mkdir(ws.images, { recursive: true });
      for (const [name, bytes] of photos) await writeFile(join(ws.images, name), bytes);
      await mkdir(ws.sparse, { recursive: true });
      await mkdir(ws.sparseText, { recursive: true });
      await writeFile(ws.denseConfig, DENSIFY_CONFIG);

      const steps = planSteps(capture, ws, gpu);
      for (const [index, step] of steps.entries()) {
        if (signal.aborted) throw new JobError('internal', 'Cancelled');
        report.update({ phase: step.id, progress: overallProgress(steps, index, 0) });
        say(`Step ${step.id}`);
        const tries = candidates(step, config, gpu);
        let best = 0; // tools restart their counters in sub-stages: never move the bar back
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
            if (signal.aborted || attempt === tries.length - 1) throw error;
            say(`${executable} failed, trying the next build: ${(error as Error).message.split('\n')[0]}`);
          }
        }
        if (step.id === 'mapper' && !existsSync(join(ws.sparse, '0'))) {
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
      if (capture.kind === 'object') {
        const object = analyzeObject({ points: cloud.positions, cameras, measures: capture.measures });
        crop = object.crop;
        analysis = object;
      } else {
        analysis = analyze({ points: cloud.positions, cameras, kind: capture.kind, measures: capture.measures });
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
        glb = cropTriangles(glb, (x, y, z) => insideCrop(box, x, y, z));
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

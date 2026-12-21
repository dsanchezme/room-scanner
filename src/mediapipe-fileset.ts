import type { InteractiveSegmenter } from '@mediapipe/tasks-vision';
import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';

/** MediaPipe's WebAssembly files, served by the app itself, as its tasks take them. */
export type WasmFileset = Parameters<typeof InteractiveSegmenter.createFromOptions>[0];

/**
 * The files for a MediaPipe task, in a worker. MediaPipe's module build registers its loader as
 * `globalThis.ModuleFactory` when imported, and takes it away once a task is made; the next task
 * needs it set again, so call this once per task.
 */
export async function mediapipeFileset(): Promise<WasmFileset> {
  const loader = new URL(wasmLoaderUrl, self.location.href).href;
  const module = (await import(/* @vite-ignore */ loader)) as { default: unknown };
  (globalThis as { ModuleFactory?: unknown }).ModuleFactory = module.default;
  return { wasmLoaderPath: loader, wasmBinaryPath: new URL(wasmBinaryUrl, self.location.href).href };
}

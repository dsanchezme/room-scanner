import { kindOf, type CaptureKind } from './kinds';

/**
 * The object library. A scanned object (a table, a chair) belongs to no project and no space:
 * the user may scan it in a store and only later, if ever, place it in a space. It is stored as
 * a capture of kind `object` under the reserved project id `OBJECT_LIBRARY_ID`, so capture,
 * measurements, export, Drive, the PC engine and the viewer work for it exactly as for a space.
 * No project record with this id exists; sync (`sync.ts`) and Drive (`views/common.ts`) treat
 * it as the library. Pure.
 */

/** Reserved `projectId` of every object. Real project ids are UUIDs, so it cannot clash. */
export const OBJECT_LIBRARY_ID = 'objects';

/** True for a scanned object (as opposed to a space of a project). */
export function isObjectScan(capture: { projectId: string; kind?: CaptureKind }): boolean {
  return capture.projectId === OBJECT_LIBRARY_ID || kindOf(capture) === 'object';
}

import { kindOf, type CaptureKind, type ObjectMode } from './kinds';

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

/** The ways of scanning an object the new-object form offers (`views/objects.ts`). */
export interface ObjectModeOffer {
  /** Shown as choices, in this order. */
  shown: ObjectMode[];
  /** Folded under "Other ways". */
  folded: ObjectMode[];
  /** Chosen at first. */
  chosen: ObjectMode;
}

/**
 * Which ways to offer. With AR tracking: AR for anything that stands on a table, and the scan mat
 * for small objects, the one way that works with a still phone (the mat turned on a plate) and
 * for plain or single-color objects. Without AR: the mat, and walking round with the compass.
 * Turning the object in the hand only for developers: it follows the turn from the object's own
 * details and assumes a turn about the vertical, which a hand does not keep, so it fails on most
 * small objects.
 */
export function objectModesOffered(arTracking: boolean, developer: boolean): ObjectModeOffer {
  const others: ObjectMode[] = developer ? ['hand'] : [];
  if (arTracking) {
    return { shown: ['ar', 'mat'], folded: developer ? ['orbit', ...others] : [], chosen: 'ar' };
  }
  return { shown: ['mat', 'orbit'], folded: others, chosen: 'mat' };
}

/** True for a scanned object (as opposed to a space of a project). */
export function isObjectScan(capture: { projectId: string; kind?: CaptureKind }): boolean {
  return capture.projectId === OBJECT_LIBRARY_ID || kindOf(capture) === 'object';
}

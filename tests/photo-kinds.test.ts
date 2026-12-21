import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import type { ModelBox } from '../src/model-format';
import { boxCorners, boxInPhoto, iou, kindsFromPhotos, type DetectedShot } from '../src/photo-kinds';

/** A phone at `c` (session space) looking at `target`, with a phone's lens (about 50° × 65°). */
function lookAt(c: Vec3, target: Vec3): ArPlace {
  const d = [target[0] - c[0], target[1] - c[1], target[2] - c[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  const forward = d.map((v) => v / len);
  const flat = Math.hypot(forward[0], forward[2]);
  const right = [-forward[2] / flat, 0, forward[0] / flat];
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return {
    view: [...right, 0, ...up, 0, ...forward.map((v) => -v), 0, ...c, 1],
    projection: [2.14, 0, 0, 0, 0, 1.57, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0],
  };
}

/** The model frame turned 30°, moved, with the floor 1.3 m under the session's origin. */
const TURN = (30 * Math.PI) / 180;
const toSession = ([x, y, z]: Vec3): Vec3 => [
  Math.cos(TURN) * x - Math.sin(TURN) * z + 2,
  y - 1.3,
  Math.sin(TURN) * x + Math.cos(TURN) * z - 1,
];

const box = (id: string, x: number, z: number, sx: number, sy: number, sz: number, yawDeg = 0): ModelBox => ({
  id,
  label: '',
  x,
  z,
  sx,
  sy,
  sz,
  yawDeg,
  status: 'ESTIMATED',
  source: 'detected',
});
// A sofa against one wall and a dining table across the room, in a 5 × 4 m room centered at 0.
const SOFA = box('sofa', -1.2, 1.4, 2.1, 0.85, 0.9);
const TABLE = box('table', 1.3, -1, 1.6, 0.75, 0.9);
const CHAIR = box('chair', 1.3, -0.2, 0.45, 0.9, 0.45);

/** Photos from places round the room, each looking at `target`, where the detector saw it as `label`. */
function shotsOf(target: ModelBox, label: string, count: number, score = 0.7): DetectedShot[] {
  const center = toSession([target.x, target.sy / 2, target.z]);
  return Array.from({ length: count }, (_, k) => {
    const a = (k / count) * Math.PI - Math.PI / 2;
    const from = toSession([
      target.x + Math.sin(a) * 2.2,
      1.4,
      target.z - Math.cos(a) * 2.2 * Math.sign(target.z || 1),
    ]);
    const place = lookAt(from, center);
    const rect = boxInPhoto(boxCorners(target).map(toSession), place)!;
    // The detector's rectangle is a little off the box's own.
    const jitter = 0.03 * Math.sin(k * 1.7);
    return { place, detections: [{ label, score, x: rect.x + jitter, y: rect.y, w: rect.w * 0.95, h: rect.h }] };
  });
}

describe('kinds of a walked room’s boxes from its photos', () => {
  it('names a box when several photos agree on what it is', () => {
    const kinds = kindsFromPhotos(
      [SOFA, TABLE],
      [...shotsOf(SOFA, 'couch', 6), ...shotsOf(TABLE, 'dining table', 5)],
      toSession,
    );
    expect(kinds.get('sofa')).toEqual({ kind: 'sofa', photos: 6, share: 1 });
    expect(kinds.get('table')).toMatchObject({ kind: 'table', photos: 5 });
  });

  it('does not trust two photos, nor photos that disagree', () => {
    expect(kindsFromPhotos([SOFA], shotsOf(SOFA, 'couch', 2), toSession).size).toBe(0);
    const mixed = [...shotsOf(SOFA, 'couch', 4), ...shotsOf(SOFA, 'bed', 4)];
    expect(kindsFromPhotos([SOFA], mixed, toSession).size).toBe(0);
    // Most photos agree: the few that do not are outvoted.
    const mostly = [...shotsOf(SOFA, 'couch', 6), ...shotsOf(SOFA, 'bed', 1)];
    expect(kindsFromPhotos([SOFA], mostly, toSession).get('sofa')).toMatchObject({ kind: 'sofa', photos: 6 });
  });

  it('gives each detection to the box it covers best: a chair by the table stays a chair', () => {
    const shots = [...shotsOf(TABLE, 'dining table', 4), ...shotsOf(CHAIR, 'chair', 4)];
    const kinds = kindsFromPhotos([SOFA, TABLE, CHAIR], shots, toSession);
    expect(kinds.get('table')?.kind).toBe('table');
    expect(kinds.get('chair')?.kind).toBe('chair');
    expect(kinds.has('sofa')).toBe(false);
  });

  it('ignores weak detections, things that are not furniture, and detections over no box', () => {
    expect(kindsFromPhotos([SOFA], shotsOf(SOFA, 'couch', 6, 0.3), toSession).size).toBe(0);
    expect(kindsFromPhotos([SOFA], shotsOf(SOFA, 'person', 6), toSession).size).toBe(0);
    const elsewhere = shotsOf(SOFA, 'couch', 6).map((s) => ({
      ...s,
      detections: s.detections.map((d) => ({ ...d, x: 0, y: 0, w: 0.1, h: 0.1 })),
    }));
    expect(kindsFromPhotos([SOFA], elsewhere, toSession).size).toBe(0);
  });
});

describe('a box drawn into a photo', () => {
  it('turns its corners with its yaw, as the viewer does', () => {
    const corners = boxCorners({ x: 0, z: 0, sx: 2, sy: 1, sz: 0, yawDeg: 90 });
    const xs = corners.map((c) => Math.round(c[0] * 100) / 100);
    const zs = corners.map((c) => Math.round(c[2] * 100) / 100);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0, 5);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(2, 5);
  });

  it('is not judged behind the camera, mostly off the picture, or tiny', () => {
    const corners = boxCorners(SOFA).map(toSession);
    const center = toSession([SOFA.x, 0.4, SOFA.z]);
    const front = toSession([SOFA.x, 1.4, SOFA.z - 2.5]);
    expect(boxInPhoto(corners, lookAt(front, center))).not.toBeNull();
    const behind = toSession([SOFA.x, 1.4, SOFA.z - 5]);
    expect(boxInPhoto(corners, lookAt(front, behind))).toBeNull();
    // Looking 30° to the side of it: most of it is off the picture.
    const aside = toSession([SOFA.x + 1.45, 0.4, SOFA.z]);
    expect(boxInPhoto(corners, lookAt(front, aside))).toBeNull();
    const far = toSession([SOFA.x, 1.4, SOFA.z - 60]);
    expect(boxInPhoto(corners, lookAt(far, center))).toBeNull();
  });

  it('measures the overlap of two rectangles', () => {
    expect(iou({ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1, h: 1 })).toBe(1);
    expect(iou({ x: 0, y: 0, w: 1, h: 1 }, { x: 0.5, y: 0, w: 1, h: 1 })).toBeCloseTo(1 / 3, 5);
    expect(iou({ x: 0, y: 0, w: 1, h: 1 }, { x: 2, y: 2, w: 1, h: 1 })).toBe(0);
  });
});

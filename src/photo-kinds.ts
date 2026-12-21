import type { ArPlace } from './ar';
import { screenPoint } from './floor-plan';
import type { Vec3 } from './hull';
import type { ModelBox, ObjectKind } from './model-format';
import type { NormRect } from './selection';

/**
 * What the boxes of a walked room are, from its photos. A small object detector (EfficientDet-Lite0,
 * the one the capture screen already uses, trained on COCO) names a few kinds of furniture in each
 * photo with a rectangle and a score. One photo alone is not to be trusted: the detector misses
 * furniture seen in part or edge on, and now and then names a pattern or a shadow. But a walk has
 * a hundred photos, each with a known pose, and the boxes are already in 3D (`room-objects.ts`):
 * so each box is drawn into each photo, each detection votes for the box it covers best, and a
 * box takes a kind only when several photos agree on it. Otherwise its kind stays the guess from
 * its size (`object-kinds.ts`). Pure, so every rule is unit tested.
 */

/** One thing the detector named in one photo: COCO's label, its score, where (share of the picture). */
export interface PhotoDetection extends NormRect {
  label: string;
  score: number;
}

/** A photo's pose and what the detector named in it. */
export interface DetectedShot {
  place: ArPlace;
  detections: readonly PhotoDetection[];
}

/** The kinds the detector can name, by its COCO label. Others (a person, a cup, a plant) are ignored. */
export const COCO_KINDS: Readonly<Record<string, ObjectKind>> = {
  couch: 'sofa',
  bed: 'bed',
  'dining table': 'table',
  chair: 'chair',
  refrigerator: 'fridge',
};

export const PHOTO_KINDS = {
  /** Detections scoring less are not counted. */
  minScore: 0.4,
  /** A detection names a box when they overlap this much (intersection over union). */
  minIou: 0.3,
  /** A box drawn more than this share outside the picture is not judged in it. */
  maxOffscreen: 0.35,
  /** A box seen this small (share of the picture's area) is too far or too small to judge. */
  minArea: 0.01,
  /** A kind must be named in at least this many photos… */
  minPhotos: 3,
  /** …and carry at least this share of the votes the box got. */
  minShare: 0.6,
};

/** A box's kind from the photos: how many photos named it, and its share of the box's votes. */
export interface SeenKind {
  kind: ObjectKind;
  photos: number;
  share: number;
}

/** The eight corners of a box, model frame (meters, floor at 0). */
export function boxCorners(box: Pick<ModelBox, 'x' | 'z' | 'sx' | 'sy' | 'sz' | 'yawDeg'>): Vec3[] {
  const rad = (box.yawDeg * Math.PI) / 180;
  const [c, s] = [Math.cos(rad), Math.sin(rad)];
  const out: Vec3[] = [];
  for (const u of [-box.sx / 2, box.sx / 2]) {
    for (const v of [-box.sz / 2, box.sz / 2]) {
      // As the viewer turns it: the box's own x runs along (cos, sin) in (x, z).
      const [x, z] = [box.x + u * c - v * s, box.z + u * s + v * c];
      out.push([x, 0, z], [x, box.sy, z]);
    }
  }
  return out;
}

/**
 * Where a box shows in a photo: the rectangle round its corners, clipped to the picture; null when
 * a corner is behind the camera, or too much of it is off the picture, or it shows too small.
 */
export function boxInPhoto(corners: readonly Vec3[], place: ArPlace, cfg = PHOTO_KINDS): NormRect | null {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const corner of corners) {
    const at = screenPoint(place, corner);
    if (!at) return null;
    [x0, y0, x1, y1] = [Math.min(x0, at.x), Math.min(y0, at.y), Math.max(x1, at.x), Math.max(y1, at.y)];
  }
  const whole = (x1 - x0) * (y1 - y0);
  const [cx0, cy0, cx1, cy1] = [Math.max(0, x0), Math.max(0, y0), Math.min(1, x1), Math.min(1, y1)];
  if (cx1 <= cx0 || cy1 <= cy0) return null;
  const shown = (cx1 - cx0) * (cy1 - cy0);
  if (shown < whole * (1 - cfg.maxOffscreen) || shown < cfg.minArea) return null;
  return { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 };
}

/** Intersection over union of two rectangles. */
export function iou(a: NormRect, b: NormRect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

/**
 * The kinds the photos agree on, by box id. `toSession` takes a point of the model frame to the AR
 * session's space, where the photos' poses are. In each photo every named detection goes to the
 * box it overlaps best (at least `minIou`), weighted by its score and the overlap; a box keeps the
 * kind with most weight when it was named so in `minPhotos` photos and holds `minShare` of the
 * box's weight. Boxes the photos do not agree on are left out.
 */
export function kindsFromPhotos(
  boxes: readonly ModelBox[],
  shots: readonly DetectedShot[],
  toSession: (p: Vec3) => Vec3,
  cfg = PHOTO_KINDS,
): Map<string, SeenKind> {
  const corners = boxes.map((b) => boxCorners(b).map(toSession));
  const weight = boxes.map(() => new Map<ObjectKind, number>());
  const photos = boxes.map(() => new Map<ObjectKind, number>());
  for (const shot of shots) {
    const named = shot.detections.filter((d) => d.score >= cfg.minScore && COCO_KINDS[d.label]);
    if (!named.length) continue;
    const seen = corners.map((c) => boxInPhoto(c, shot.place, cfg));
    // One vote per box and kind per photo: two overlapping detections of one sofa count once.
    const voted = boxes.map(() => new Map<ObjectKind, number>());
    for (const d of named) {
      let best = -1;
      let bestIou = cfg.minIou;
      seen.forEach((rect, i) => {
        const overlap = rect ? iou(rect, d) : 0;
        if (overlap >= bestIou) [best, bestIou] = [i, overlap];
      });
      if (best < 0) continue;
      const kind = COCO_KINDS[d.label];
      voted[best].set(kind, Math.max(voted[best].get(kind) ?? 0, d.score * bestIou));
    }
    voted.forEach((votes, i) => {
      for (const [kind, w] of votes) {
        weight[i].set(kind, (weight[i].get(kind) ?? 0) + w);
        photos[i].set(kind, (photos[i].get(kind) ?? 0) + 1);
      }
    });
  }
  const out = new Map<string, SeenKind>();
  boxes.forEach((box, i) => {
    const total = [...weight[i].values()].reduce((a, b) => a + b, 0);
    const top = [...weight[i]].sort((a, b) => b[1] - a[1])[0];
    if (!top) return;
    const [kind, w] = top;
    const count = photos[i].get(kind) ?? 0;
    if (count >= cfg.minPhotos && w >= total * cfg.minShare) {
      out.set(box.id, { kind, photos: count, share: Math.round((w / total) * 100) / 100 });
    }
  });
  return out;
}

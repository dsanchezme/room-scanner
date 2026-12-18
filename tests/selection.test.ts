import { describe, expect, it } from 'vitest';
import type { Mask } from '../src/hull';
import {
  coverTransform,
  fitSize,
  follow,
  frameToScreen,
  hintBoxes,
  innerPoint,
  LOST_AFTER,
  MAX_HINTS,
  offCenter,
  overlap,
  pickAt,
  pickTracked,
  screenToFrame,
  selectAt,
  selectParts,
  cropAround,
  cutByCrop,
  inCrop,
  targetOf,
  TargetTracker,
  type NormPoint,
  type NormRect,
  type OutlineAt,
  type Size,
} from '../src/selection';

const mask = (rows: string[]): Mask => ({
  width: rows[0].length,
  height: rows.length,
  data: Uint8Array.from(rows.join('').split(''), (c) => (c === '#' ? 1 : 0)),
});
const count = (m: Mask) => m.data.reduce((n, v) => n + v, 0);

/**
 * A fake outline model over a scene of rectangles (shares of the frame): the rectangle under the
 * point is outlined, the way MagicTouch outlines the object at the point it is given; nothing
 * when the point is on the background.
 */
function fakeModel(objects: NormRect[], calls: NormPoint[] = []): OutlineAt {
  return async (point: NormPoint, size: Size) => {
    calls.push(point);
    const inside = (o: NormRect, x: number, y: number) => x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h;
    const hit = objects.find((o) => inside(o, point.x, point.y));
    const data = new Uint8Array(size.width * size.height);
    for (let y = 0; y < size.height && hit; y++) {
      for (let x = 0; x < size.width; x++) {
        if (inside(hit, (x + 0.5) / size.width, (y + 0.5) / size.height)) data[y * size.width + x] = 1;
      }
    }
    return { width: size.width, height: size.height, data };
  };
}

const frame: Size = { width: 1440, height: 1920 }; // portrait, like a phone held upright

describe('screen and frame coordinates', () => {
  it('maps a tap through object-fit: cover and back', () => {
    const view = { width: 390, height: 844 }; // taller than the frame: its sides are cut off
    const { scale, offsetX, offsetY } = coverTransform(view, frame);
    expect(scale).toBeCloseTo(844 / 1920);
    expect(offsetY).toBeCloseTo(0);
    expect(offsetX).toBeLessThan(0);
    expect(screenToFrame({ x: 195, y: 422 }, view, frame)).toEqual({ x: 0.5, y: 0.5 });
    const p = { x: 0.4, y: 0.7 };
    const back = screenToFrame(frameToScreen(p, view, frame), view, frame);
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });

  it('clamps a tap outside the frame to its edge', () => {
    expect(screenToFrame({ x: -50, y: 2000 }, { width: 300, height: 400 }, { width: 300, height: 400 })).toEqual({
      x: 0,
      y: 1,
    });
  });
});

describe('mask sizes', () => {
  it('sizes a mask to the frame', () => {
    expect(fitSize(frame, 160)).toEqual({ width: 120, height: 160 });
  });
});

describe('picking a region', () => {
  const two = mask(['##......', '##......', '........', '.....###', '.....###']);

  it('keeps the region under the tap', () => {
    const picked = pickAt(two, { x: 0.8, y: 0.8 })!;
    expect(count(picked)).toBe(6);
    expect(picked.data[0]).toBe(0);
  });

  it('takes a region just beside the tap, but not one far away', () => {
    const near = pickAt(mask(['........................', '..........####........', '..........####........']), {
      x: 9 / 24,
      y: 0.5,
    });
    expect(near && count(near)).toBe(8);
    expect(pickAt(two, { x: 0.5, y: 0.1 })).toBeNull();
    expect(pickAt(mask(['....', '....']), { x: 0.5, y: 0.5 })).toBeNull();
  });

  it('follows the region that overlaps the last place most', () => {
    const previous = { x: 0.8, y: 0.8, box: { x: 0.6, y: 0.55, w: 0.4, h: 0.45 }, share: 0.15 };
    expect(count(pickTracked(two, previous)!)).toBe(6);
    expect(pickTracked(two, { ...previous, box: { x: 0.3, y: 0, w: 0.2, h: 0.2 } })).toBeNull();
  });

  it('measures intersection over union', () => {
    expect(overlap({ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1, h: 1 })).toBe(1);
    expect(overlap({ x: 0, y: 0, w: 1, h: 1 }, { x: 2, y: 2, w: 1, h: 1 })).toBe(0);
    expect(overlap({ x: 0, y: 0, w: 2, h: 1 }, { x: 1, y: 0, w: 2, h: 1 })).toBeCloseTo(1 / 3);
  });

  it('describes where the object is', () => {
    const t = targetOf(mask(['....', '.##.', '.##.', '....']))!;
    expect(t).toEqual({ x: 0.5, y: 0.5, box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, share: 0.25 });
    expect(targetOf(mask(['..', '..']))).toBeNull();
  });

  it('finds the point deepest inside an object, even a hollow one', () => {
    // A U shape: its center of pixels is in the gap, its deepest point in the thick base.
    const u = mask([
      '##....##',
      '##....##',
      '##....##',
      '##....##',
      '##....##',
      '##....##',
      '##....##',
      '########',
      '########',
      '########',
    ]);
    const p = innerPoint(u)!;
    const at = (q: NormPoint) => u.data[Math.floor(q.y * u.height) * u.width + Math.floor(q.x * u.width)];
    expect(at(p)).toBe(1);
    expect(p.y).toBeGreaterThan(0.5);
    const center = targetOf(u)!;
    expect(at(center)).toBe(0);
    expect(innerPoint(mask(['...', '...']))).toBeNull();
  });
});

describe('hints before the tap', () => {
  it('drops boxes that are the whole scene and keeps the surest few', () => {
    const box = (score: number, side = 0.2) => ({ x: 0.1, y: 0.1, w: side, h: side, score });
    const boxes = hintBoxes([box(0.4), box(0.9, 1), box(0.8), ...Array.from({ length: 10 }, () => box(0.5))]);
    expect(boxes).toHaveLength(MAX_HINTS);
    expect(boxes.every((b) => b.w < 1)).toBe(true);
    expect(boxes[0]).toEqual({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
    expect(hintBoxes([box(0.4)])).toHaveLength(1);
  });
});

describe('selectAt', () => {
  const vase: NormRect = { x: 0.4, y: 0.4, w: 0.15, h: 0.2 };
  const lamp: NormRect = { x: 0.05, y: 0.1, w: 0.1, h: 0.3 };

  it('outlines the tapped object, not the other one', async () => {
    const found = await selectAt({ x: 0.1, y: 0.25 }, frame, fakeModel([vase, lamp]));
    expect(found).not.toBeNull();
    expect(found!.target.x).toBeCloseTo(lamp.x + lamp.w / 2, 1);
    expect(found!.target.box.h).toBeCloseTo(lamp.h, 1);
  });

  it('asks the model once, at the tapped point', async () => {
    const calls: NormPoint[] = [];
    await selectAt({ x: 0.47, y: 0.5 }, frame, fakeModel([vase], calls));
    expect(calls).toEqual([{ x: 0.47, y: 0.5 }]);
  });

  it('finds nothing where nothing stands out', async () => {
    expect(await selectAt({ x: 0.9, y: 0.9 }, frame, fakeModel([vase]))).toBeNull();
  });
});

describe('following the object', () => {
  it('finds it again after it moved a little, and ignores a neighbour', async () => {
    const start = await selectAt({ x: 0.47, y: 0.5 }, frame, fakeModel([{ x: 0.4, y: 0.4, w: 0.15, h: 0.2 }]));
    const moved = { x: 0.45, y: 0.42, w: 0.15, h: 0.2 };
    const neighbour = { x: 0.7, y: 0.4, w: 0.1, h: 0.2 };
    const next = await follow(start!, frame, fakeModel([moved, neighbour]));
    expect(next!.target.x).toBeCloseTo(moved.x + moved.w / 2, 1);
  });

  it('points the model at the last deepest point, then at the middle of the box', async () => {
    const start = await selectAt({ x: 0.47, y: 0.5 }, frame, fakeModel([{ x: 0.4, y: 0.4, w: 0.15, h: 0.2 }]));
    const calls: NormPoint[] = [];
    // The object moved so far that the old anchor is now on the background.
    const moved = { x: 0.45, y: 0.45, w: 0.15, h: 0.2 };
    const next = await follow({ ...start!, anchor: { x: 0.41, y: 0.41 } }, frame, fakeModel([moved], calls));
    expect(calls).toHaveLength(2);
    expect(next!.target.x).toBeCloseTo(moved.x + moved.w / 2, 1);
  });

  it('does not jump to another object under the old point', async () => {
    const start = await selectAt({ x: 0.47, y: 0.5 }, frame, fakeModel([{ x: 0.4, y: 0.4, w: 0.15, h: 0.2 }]));
    const elsewhere = { x: 0.0, y: 0.0, w: 0.1, h: 0.1 };
    const intruder = { x: 0.3, y: 0.3, w: 0.6, h: 0.6 }; // big, covers the old place
    expect(await follow(start!, frame, fakeModel([elsewhere]))).toBeNull();
    const next = await follow(start!, frame, fakeModel([intruder]));
    expect(next).toBeNull();
  });

  it('reports nothing when the object left the view', async () => {
    const start = await selectAt({ x: 0.47, y: 0.5 }, frame, fakeModel([{ x: 0.4, y: 0.4, w: 0.15, h: 0.2 }]));
    expect(await follow(start!, frame, fakeModel([]))).toBeNull();
  });

  it('counts the object lost only after several misses in a row', () => {
    const t = { x: 0.5, y: 0.5, box: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, share: 0.04 };
    const anchor = { x: 0.5, y: 0.5 };
    const tracker = new TargetTracker({ target: t, anchor });
    for (let i = 0; i < LOST_AFTER - 1; i++) tracker.update(null);
    expect(tracker.lost).toBe(false);
    tracker.update(null);
    expect(tracker.lost).toBe(true);
    tracker.update({ target: { ...t, x: 0.6 }, anchor });
    expect(tracker.lost).toBe(false);
    expect(tracker.target.x).toBe(0.6);
  });

  it('measures how far from the middle the object is', () => {
    expect(offCenter({ x: 0.5, y: 0.5 })).toBe(0);
    expect(offCenter({ x: 1, y: 0.5 })).toBe(1);
    expect(offCenter({ x: 0.5, y: 0.25 })).toBe(0.5);
  });
});

describe('selectParts', () => {
  // A box seen from above: its lit top and its shaded side meet with a pixel-wide crack between them.
  const top = { x: 0.4, y: 0.4, w: 0.2, h: 0.1 };
  const side = { x: 0.4, y: 0.503, w: 0.2, h: 0.08 };
  const table = { x: 0, y: 0, w: 1, h: 1 };

  it('joins the faces outlined from several points and closes the crack between them', async () => {
    const found = (await selectParts(
      [
        { x: 0.5, y: 0.45 },
        { x: 0.5, y: 0.55 },
      ],
      frame,
      fakeModel([top, side]),
    ))!;
    expect(found.target.box.y).toBeCloseTo(0.4, 1);
    expect(found.target.box.y + found.target.box.h).toBeCloseTo(0.583, 1);
    // One solid region: the crack is gone.
    const column = Math.floor(0.5 * found.mask.width);
    const rows = Array.from({ length: found.mask.height }, (_, y) => found.mask.data[y * found.mask.width + column]);
    const first = rows.indexOf(1);
    const last = rows.lastIndexOf(1);
    expect(rows.slice(first, last + 1).every((v) => v === 1)).toBe(true);
  });

  it('skips points off the frame or on nothing, and a region that took the table', async () => {
    const calls: NormPoint[] = [];
    const found = (await selectParts(
      [
        { x: 0.5, y: 0.45 },
        { x: 1.2, y: 0.5 },
        { x: 0.9, y: 0.9 },
      ],
      frame,
      fakeModel([top, table], calls),
    ))!;
    expect(calls).toHaveLength(2);
    expect(found.target.box.w).toBeCloseTo(0.2, 1);
    expect(await selectParts([{ x: 0.1, y: 0.1 }], frame, fakeModel([top]))).toBeNull();
  });
});

describe('outlining from a close crop', () => {
  const portrait = { width: 864, height: 1920 };

  it('crops a square round the object, twice its size, inside the frame', () => {
    const crop = cropAround({ x: 0.45, y: 0.48, w: 0.1, h: 0.03 }, portrait);
    expect(crop.w * portrait.width).toBeCloseTo(crop.h * portrait.height, 5);
    expect(crop.w * portrait.width).toBeCloseTo(0.3 * 864, 5); // at least 30 % of the short side
    expect(crop.x + crop.w / 2).toBeCloseTo(0.5, 5);
    const edge = cropAround({ x: 0.9, y: 0.0, w: 0.1, h: 0.05 }, portrait);
    expect(edge.x + edge.w).toBeLessThanOrEqual(1);
    expect(edge.y).toBe(0);
  });

  it("puts the crop's outline back in place, finer than outlining the whole frame", async () => {
    const box = { x: 0.48, y: 0.49, w: 0.04, h: 0.02 };
    const crop = cropAround(box, portrait);
    // The fake model sees the crop: the object's rectangle in crop shares.
    const inCropBox = {
      x: (box.x - crop.x) / crop.w,
      y: (box.y - crop.y) / crop.h,
      w: box.w / crop.w,
      h: box.h / crop.h,
    };
    const size = { width: 461, height: 1024 };
    const found = (await selectParts([{ x: 0.5, y: 0.5 }], portrait, inCrop(fakeModel([inCropBox]), crop), 1024))!;
    expect(found.target.box.x).toBeCloseTo(box.x, 2);
    expect(found.target.box.w).toBeCloseTo(box.w, 2);
    expect(found.mask.width).toBe(size.width);
    expect(cutByCrop(found.target.box, crop)).toBe(false);
    // A point outside the crop finds nothing.
    expect(await selectParts([{ x: 0.05, y: 0.05 }], portrait, inCrop(fakeModel([inCropBox]), crop))).toBeNull();
  });

  it('notices an object the crop cut', () => {
    const crop = { x: 0.2, y: 0.3, w: 0.5, h: 0.2 };
    expect(cutByCrop({ x: 0.2, y: 0.35, w: 0.1, h: 0.1 }, crop)).toBe(true);
    expect(cutByCrop({ x: 0.3, y: 0.35, w: 0.1, h: 0.1 }, crop)).toBe(false);
    // An edge of the frame is not a cut.
    expect(cutByCrop({ x: 0, y: 0.35, w: 0.1, h: 0.1 }, { ...crop, x: 0 })).toBe(false);
  });
});

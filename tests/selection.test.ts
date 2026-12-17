import { describe, expect, it } from 'vitest';
import type { Mask } from '../src/hull';
import {
  coverTransform,
  cropAround,
  fitSize,
  follow,
  frameToScreen,
  LOST_AFTER,
  MIN_TRACK_CROP,
  offCenter,
  overflowsCrop,
  overlap,
  pickAt,
  pickTracked,
  placeInFrame,
  screenToFrame,
  selectAt,
  targetOf,
  TargetTracker,
  trackingCrop,
  type NormRect,
  type SegmentCrop,
  type Size,
} from '../src/selection';

const mask = (rows: string[]): Mask => ({
  width: rows[0].length,
  height: rows.length,
  data: Uint8Array.from(rows.join('').split(''), (c) => (c === '#' ? 1 : 0)),
});
const count = (m: Mask) => m.data.reduce((n, v) => n + v, 0);

/**
 * A fake model over a scene of rectangles (shares of the frame): every rectangle that shows in
 * the crop is salient, the way U²-Net marks whatever stands out.
 */
function fakeModel(objects: NormRect[], calls: NormRect[] = []): SegmentCrop {
  return async (crop: NormRect, size: Size) => {
    calls.push(crop);
    const data = new Uint8Array(size.width * size.height);
    for (let y = 0; y < size.height; y++) {
      for (let x = 0; x < size.width; x++) {
        const fx = crop.x + ((x + 0.5) / size.width) * crop.w;
        const fy = crop.y + ((y + 0.5) / size.height) * crop.h;
        if (objects.some((o) => fx >= o.x && fx < o.x + o.w && fy >= o.y && fy < o.y + o.h))
          data[y * size.width + x] = 1;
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

describe('crops', () => {
  it('centers a square crop on the tap and keeps it inside the frame', () => {
    const c = cropAround({ x: 0.5, y: 0.5 }, 0.45, frame);
    expect(c.w * frame.width).toBeCloseTo(c.h * frame.height); // square in pixels
    expect(c.x + c.w / 2).toBeCloseTo(0.5);
    const edge = cropAround({ x: 0.02, y: 0.98 }, 0.45, frame);
    expect(edge.x).toBe(0);
    expect(edge.y + edge.h).toBeCloseTo(1);
  });

  it('never goes beyond the whole frame', () => {
    expect(cropAround({ x: 0.3, y: 0.3 }, 1, frame)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('follows the target with a margin, and never with a tiny crop', () => {
    const small = trackingCrop({ x: 0.5, y: 0.5, box: { x: 0.49, y: 0.49, w: 0.02, h: 0.02 }, share: 0 }, frame);
    expect(small.h).toBeCloseTo(MIN_TRACK_CROP);
    const big = trackingCrop({ x: 0.5, y: 0.5, box: { x: 0.3, y: 0.35, w: 0.4, h: 0.3 }, share: 0 }, frame);
    expect(big.w * frame.width).toBeGreaterThan(0.4 * frame.width * 1.5);
    expect(big.x).toBeLessThan(0.3);
  });

  it('places a crop mask in the frame mask', () => {
    const placed = placeInFrame(mask(['##', '##']), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, { width: 4, height: 4 });
    expect(Array.from(placed.data)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1]);
  });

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

  it('notices an object that fills its crop out to the sides', () => {
    const inner: NormRect = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
    expect(overflowsCrop(mask(['####', '####', '####']), inner)).toBe(true);
    expect(overflowsCrop(mask(['....', '.##.', '....']), inner)).toBe(false);
    // Edges that are the frame's own do not count: the object cannot be bigger there.
    expect(overflowsCrop(mask(['####', '####', '####']), { x: 0, y: 0, w: 1, h: 1 })).toBe(false);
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

  it('widens the crop while the object fills it', async () => {
    const table: NormRect = { x: 0.1, y: 0.3, w: 0.8, h: 0.45 };
    const calls: NormRect[] = [];
    const found = await selectAt({ x: 0.5, y: 0.5 }, frame, fakeModel([table], calls));
    expect(calls.length).toBeGreaterThan(1);
    expect(found!.target.box.w).toBeCloseTo(table.w, 1);
  });

  it('stops at the snug crop when the object fits in it', async () => {
    const calls: NormRect[] = [];
    await selectAt({ x: 0.47, y: 0.5 }, frame, fakeModel([vase], calls));
    expect(calls).toHaveLength(1);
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
    const next = await follow(start!.target, frame, fakeModel([moved, neighbour]));
    expect(next!.target.x).toBeCloseTo(moved.x + moved.w / 2, 1);
  });

  it('reports nothing when the object left the view', async () => {
    const start = await selectAt({ x: 0.47, y: 0.5 }, frame, fakeModel([{ x: 0.4, y: 0.4, w: 0.15, h: 0.2 }]));
    expect(await follow(start!.target, frame, fakeModel([]))).toBeNull();
  });

  it('counts the object lost only after several misses in a row', () => {
    const t = { x: 0.5, y: 0.5, box: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, share: 0.04 };
    const tracker = new TargetTracker(t);
    for (let i = 0; i < LOST_AFTER - 1; i++) tracker.update(null);
    expect(tracker.lost).toBe(false);
    tracker.update(null);
    expect(tracker.lost).toBe(true);
    tracker.update({ ...t, x: 0.6 });
    expect(tracker.lost).toBe(false);
    expect(tracker.target.x).toBe(0.6);
  });

  it('measures how far from the middle the object is', () => {
    expect(offCenter({ x: 0.5, y: 0.5 })).toBe(0);
    expect(offCenter({ x: 1, y: 0.5 })).toBe(1);
    expect(offCenter({ x: 0.5, y: 0.25 })).toBe(0.5);
  });
});

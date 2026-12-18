import { describe, expect, it } from 'vitest';
import {
  anglesRound,
  arCamera,
  belowBox,
  cameraCenter,
  expectedBox,
  fillShare,
  flipRows,
  plausibleOutline,
  widthAt,
  middleGuess,
  promptPoints,
  RayMeet,
  objectPoint,
  projectPoint,
  rayDirection,
  targetInView,
  turnRate,
  worldRay,
  type ArPlace,
} from '../src/ar';
import { project, type Vec3 } from '../src/hull';

/** A WebXR-style view matrix for a camera at `eye` looking at `at` (column-major, camera looks along −Z). */
export function lookAt(eye: Vec3, at: Vec3): number[] {
  const f = at.map((v, i) => v - eye[i]);
  const fn = Math.hypot(...f);
  const fwd = f.map((v) => v / fn);
  const up0 = [0, 1, 0];
  let right = [fwd[1] * up0[2] - fwd[2] * up0[1], fwd[2] * up0[0] - fwd[0] * up0[2], fwd[0] * up0[1] - fwd[1] * up0[0]];
  const rn = Math.hypot(...right);
  right = right.map((v) => v / rn);
  const up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  return [...right, 0, ...up, 0, -fwd[0], -fwd[1], -fwd[2], 0, eye[0], eye[1], eye[2], 1];
}

/** A phone camera's projection: portrait 864 × 1920, about 60° across, principal point a little off. */
export const PROJECTION = [2.2, 0, 0, 0, 0, 0.99, 0, 0, 0.02, -0.01, -1.0001, -1, 0, 0, -0.02, 0];

const place = (eye: Vec3, at: Vec3): ArPlace => ({ view: lookAt(eye, at), projection: PROJECTION });

describe('AR photos', () => {
  const p = place([0.3, 1.2, 0.4], [0, 0.8, 0]);

  it('gives hull cameras that project points where WebXR would', () => {
    const cam = arCamera(p, 864, 1920);
    expect(cameraCenter(p)).toEqual([0.3, 1.2, 0.4]);
    for (const point of [
      [0, 0.8, 0],
      [0.05, 0.85, -0.03],
      [-0.06, 0.8, 0.02],
    ] as Vec3[]) {
      const ours = project(cam, ...point)!;
      const theirs = projectPoint(p, point)!;
      expect(ours.px / 864).toBeCloseTo(theirs.x, 6);
      expect(ours.py / 1920).toBeCloseTo(theirs.y, 6);
    }
  });

  it('puts the point looked at in the middle, offset by the principal point', () => {
    const at = projectPoint(p, [0, 0.8, 0])!;
    expect(at.x).toBeCloseTo(0.5 - 0.01, 6);
    expect(at.y).toBeCloseTo(0.5 - 0.005, 6);
    expect(projectPoint(p, [0.6, 1.6, 0.8])).toBeNull(); // behind the camera
  });

  it('casts the ray through a point of the photo back onto that point', () => {
    const target: Vec3 = [0.04, 0.82, -0.02];
    const at = projectPoint(p, target)!;
    const d = rayDirection(PROJECTION, at.x, at.y);
    // In session space: the view's rotation applied to d.
    const m = p.view;
    const world = [0, 1, 2].map((r) => m[r] * d[0] + m[4 + r] * d[1] + m[8 + r] * d[2]);
    const toTarget = target.map((v, i) => v - m[12 + i]);
    const n = Math.hypot(...toTarget);
    world.forEach((v, i) => expect(v).toBeCloseTo(toTarget[i] / n, 6));
  });

  it('says where the phone is round the object, as the orbit capture does', () => {
    const south = anglesRound([0, 1.2, 0.5], [0, 0.8, 0]);
    expect(south.headingDeg).toBeCloseTo(0, 6);
    expect(south.pitchDeg).toBeCloseTo((-Math.atan2(0.4, 0.5) * 180) / Math.PI, 6);
    expect(anglesRound([-0.5, 0.8, 0], [0, 0.8, 0]).headingDeg).toBeCloseTo(90, 6);
    expect(anglesRound([0.5, 0.8, 0], [0, 0.8, 0]).headingDeg).toBeCloseTo(270, 6);
  });

  it('measures how fast the camera turns', () => {
    const a = place([0, 1, 1], [0, 1, 0]);
    const b = place([0, 1, 1], [Math.tan((10 * Math.PI) / 180), 1, 0]);
    expect(turnRate(a, b, 0.5)).toBeCloseTo(20, 4);
    expect(turnRate(a, a, 0.5)).toBeCloseTo(0, 4);
  });
});

describe('finding the object from a tap', () => {
  const p = place([0.3, 1.2, 0.4], [0, 0.8, 0]);

  it('casts the ray through a point of the photo in session space', () => {
    const at = projectPoint(p, [0.05, 0.82, -0.02])!;
    const { origin, direction } = worldRay(p, at.x, at.y);
    expect(origin).toEqual([0.3, 1.2, 0.4]);
    const to = [0.05 - 0.3, 0.82 - 1.2, -0.02 - 0.4];
    const n = Math.hypot(...to);
    direction.forEach((v, i) => expect(v).toBeCloseTo(to[i] / n, 6));
  });

  it('puts the object point on the ray above the floor point in front of the base', () => {
    const through = worldRay(p, ...(Object.values(projectPoint(p, [0, 0.8, 0])!) as [number, number]));
    const point = objectPoint(through, [0.02, 0.75, 0.03]);
    // Nearest the vertical through the floor point, on the ray towards the object's middle.
    expect(Math.hypot(point[0] - 0.02, point[2] - 0.03)).toBeLessThan(0.03);
    expect(point[1]).toBeGreaterThan(0.75);
    expect(point[1]).toBeLessThan(1.2);
    // Looking straight down: the floor point itself.
    expect(objectPoint({ origin: [0, 1, 0], direction: [0, -1, 0] }, [0, 0.7, 0])).toEqual([0, 0.7, 0]);
  });

  it('looks for the surface just below the box', () => {
    expect(belowBox({ x: 0.4, y: 0.3, w: 0.2, h: 0.4 })).toEqual({ x: 0.5, y: 0.72 });
    expect(belowBox({ x: 0.4, y: 0.3, w: 0.2, h: 0.7 }).y).toBeLessThan(1);
  });

  it('says whether the object is in the picture and how far from the middle', () => {
    expect(targetInView(p, [0, 0.8, 0]).lost).toBe(false);
    expect(targetInView(p, [0, 0.8, 0]).offCenter).toBeLessThan(0.05);
    expect(targetInView(p, [2, 0.8, 0]).lost).toBe(true);
    expect(targetInView(p, [0.6, 1.6, 0.8]).lost).toBe(true); // behind the camera
  });

  it('flips rows read from WebGL', () => {
    const pixels = new Uint8Array([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
    expect([...flipRows(pixels, 1, 3)]).toEqual([3, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1]);
  });
});

describe("the object's middle", () => {
  it('guesses it behind and below the front point from the tap', () => {
    const p = place([0, 1, 0.4], [0, 0.8, 0]);
    // A front point at the top of a 6 cm object on a surface at 0.74, about 12 cm wide as seen.
    const width = 0.12 / ((2 * 0.45) / PROJECTION[0]);
    const middle = middleGuess(p, [0, 0.8, 0.03], width, 0.74);
    expect(middle[1]).toBeCloseTo(0.77, 5);
    expect(middle[2]).toBeLessThan(0.03); // pushed away from the camera
    expect(middle[2]).toBeGreaterThan(-0.03);
    expect(middleGuess(p, [0, 0.8, 0.03], width, null)[1]).toBe(0.8);
  });

  it('prompts at the middle and half way down to the surface', () => {
    expect(promptPoints([0, 0.8, 0], 0.7)).toEqual([
      [0, 0.8, 0],
      [0, 0.75, 0],
    ]);
    expect(promptPoints([0, 0.8, 0], null)).toEqual([[0, 0.8, 0]]);
  });

  it('finds where rays from round the object meet', () => {
    const middle: Vec3 = [0.1, 0.77, -0.4];
    const meet = new RayMeet();
    for (const [i, eye] of (
      [
        [0.5, 1.1, -0.4],
        [0.1, 1.1, 0.0],
        [-0.3, 1.0, -0.4],
      ] as Vec3[]
    ).entries()) {
      const at = projectPoint(place(eye, middle), middle)!;
      meet.add(worldRay(place(eye, middle), at.x, at.y));
      if (i === 1) expect(meet.point()).toBeNull();
    }
    meet.point()!.forEach((v, k) => expect(v).toBeCloseTo(middle[k], 3));
  });
});

describe('how much of the picture the object fills', () => {
  it('turns a share of the picture into meters and back', () => {
    const p = place([0, 1, 0.3], [0, 1, 0]);
    expect(fillShare(p, [0, 1, 0], 0.04)).toBeCloseTo((0.04 * PROJECTION[0]) / 0.6, 6);
    expect(widthAt(p, [0, 1, 0], fillShare(p, [0, 1, 0], 0.04))).toBeCloseTo(0.04, 6);
  });
});

describe('outlines that can be the object', () => {
  const p = place([0, 1.1, 0.35], [0, 0.8, 0]);
  const frame = { width: 432, height: 960 };
  const middle: Vec3 = [0, 0.8, 0];
  const at = projectPoint(p, middle)!;
  const fill = fillShare(p, middle, 0.04);
  const around = (w: number, dx = 0) => ({ x: at.x + dx - w / 2, y: at.y - 0.02, w, h: 0.04 });

  it('keeps an outline where the object shows, about its size', () => {
    expect(plausibleOutline(p, middle, 0.04, around(fill), frame)).toBe(true);
    expect(plausibleOutline(p, middle, 0.04, around(fill * 1.4), frame)).toBe(true);
  });

  it('drops a square of the table beside it, the whole table, or a sliver', () => {
    expect(plausibleOutline(p, middle, 0.04, around(fill, 3 * fill), frame)).toBe(false);
    expect(plausibleOutline(p, middle, 0.04, { x: 0, y: 0.3, w: 1, h: 0.7 }, frame)).toBe(false);
    expect(plausibleOutline(p, middle, 0.04, around(fill * 0.2), frame)).toBe(false);
    const box = expectedBox(p, middle, 0.04, frame)!;
    expect(plausibleOutline(p, middle, 0.04, box, frame)).toBe(true);
    expect(box.w * frame.width).toBeCloseTo(box.h * frame.height, 6);
    // Without a size, only the place counts.
    expect(plausibleOutline(p, middle, null, around(fill * 0.2), frame)).toBe(true);
  });
});

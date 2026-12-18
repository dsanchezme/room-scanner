import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/hull';
import { project } from '../src/hull';
import {
  cameraCenter,
  fitHomography,
  focalFromHomography,
  layoutOf,
  MAT_LAYOUTS,
  MatTracker,
  markerCorners,
  matCamera,
  placeView,
  poseFromHomography,
  scaleFromCenters,
  projectMat,
  solveMat,
  tiltDeg,
  viewAngles,
  type MatLayout,
  type MatPose,
  type MatView,
} from '../src/mat';
import { PREVIEW_SIDE } from '../src/mat-client';
import { MatDetector } from '../src/mat-detect';
import { phonePreview, poseLookingAt, renderMatPhoto } from './synthetic-mat';

const A4 = MAT_LAYOUTS.a4;
const FOCAL = 0.8;
const W = 1280;
const H = 960;

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Deterministic noise in [−1, 1]. */
function noise(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return (s / 2147483648) * 2 - 1;
  };
}

/** What a perfect detector would report for `pose`, with `jitter` pixels of noise per corner. */
function viewOf(layout: MatLayout, pose: MatPose, jitter = 0, seed = 1): MatView {
  const rand = noise(seed);
  const side = Math.max(W, H);
  const sightings = layout.markers.flatMap((m) => {
    const corners = markerCorners(layout, m).map((p) => projectMat(pose, FOCAL, p));
    if (corners.some((c) => !c)) return [];
    const pixels = corners.map((c): [number, number] => [
      c![0] * side + W / 2 + rand() * jitter,
      c![1] * side + H / 2 + rand() * jitter,
    ]);
    if (pixels.some(([x, y]) => x < 0 || y < 0 || x >= W || y >= H)) return [];
    return [{ id: m.id, corners: pixels }];
  });
  return { width: W, height: H, sightings };
}

describe('mat layouts', () => {
  for (const layout of Object.values(MAT_LAYOUTS)) {
    it(`keeps every ${layout.paper} marker on the sheet, apart, and round a free middle`, () => {
      expect(layout.markers.length).toBeGreaterThanOrEqual(16);
      for (const m of layout.markers) {
        expect(m.u).toBeGreaterThanOrEqual(0.01);
        expect(m.v).toBeGreaterThanOrEqual(0.01);
        expect(m.u + layout.marker).toBeLessThanOrEqual(layout.width - 0.01);
        expect(m.v + layout.marker).toBeLessThanOrEqual(layout.height - 0.01);
        // Not inside the free middle.
        const inFree =
          m.u + layout.marker > layout.free.u0 &&
          m.u < layout.free.u1 &&
          m.v + layout.marker > layout.free.v0 &&
          m.v < layout.free.v1;
        expect(inFree).toBe(false);
      }
      for (const [i, a] of layout.markers.entries()) {
        for (const b of layout.markers.slice(i + 1)) {
          const apart = Math.max(Math.abs(a.u - b.u), Math.abs(a.v - b.v));
          expect(apart).toBeGreaterThanOrEqual(layout.marker + 0.005);
        }
      }
      expect(layout.free.u1 - layout.free.u0).toBeGreaterThan(0.12);
      expect(layout.free.v1 - layout.free.v0).toBeGreaterThan(0.18);
    });
  }

  it('gives each paper its own marker ids, so the photos tell which sheet was printed', () => {
    const a4 = new Set(MAT_LAYOUTS.a4.markers.map((m) => m.id));
    expect(MAT_LAYOUTS.letter.markers.some((m) => a4.has(m.id))).toBe(false);
    const letterView = { sightings: [{ id: MAT_LAYOUTS.letter.markers[3].id, corners: [] }] };
    expect(layoutOf([letterView])?.paper).toBe('letter');
    expect(layoutOf([{ sightings: [{ id: 999, corners: [] }] }])).toBeNull();
  });
});

describe('pose from the markers', () => {
  const pose = poseLookingAt(40, -45, 0.45, [0, 0.03, 0]);

  it('reports where the camera is round the mat in the orbit capture terms', () => {
    const at = viewAngles(poseLookingAt(130, -35, 0.5, [0, 0, 0]));
    expect(at.headingDeg).toBeCloseTo(130, 6);
    expect(at.pitchDeg).toBeCloseTo(-35, 6);
    expect(at.distance).toBeCloseTo(0.5, 6);
    expect(tiltDeg(poseLookingAt(0, -90 + 1e-9, 0.5, [0, 0, 0]))).toBeCloseTo(0, 3);
    expect(tiltDeg(poseLookingAt(0, -30, 0.5, [0, 0, 0]))).toBeCloseTo(60, 6);
  });

  it('fits the homography and recovers the focal length and the pose from one tilted view', () => {
    const view = viewOf(A4, pose);
    const world = view.sightings.flatMap((s) =>
      markerCorners(
        A4,
        A4.markers.find((m) => m.id === s.id)!,
      ),
    );
    const image = view.sightings.flatMap((s) =>
      s.corners.map(([x, y]): [number, number] => [(x - W / 2) / W, (y - H / 2) / W]),
    );
    const h = fitHomography(
      world.map((p) => [p[0], p[2]]),
      image,
    )!;
    expect(focalFromHomography(h)).toBeCloseTo(FOCAL, 4);
    const found = poseFromHomography(h, FOCAL)!;
    expect(distance(cameraCenter(found), cameraCenter(pose))).toBeLessThan(1e-6);
  });

  it('places a photo within a millimeter despite noisy corners and a misread marker', () => {
    const view = viewOf(A4, pose, 0.7, 7);
    // A marker read as another one of the sheet: its corners are where the wrong marker is not.
    // The first marker read with the id of the last one, which is out of sight.
    const misread = { ...view.sightings[0], id: view.sightings[view.sightings.length - 1].id };
    const placed = placeView(A4, { ...view, sightings: [...view.sightings.slice(1, -1), misread] }, FOCAL)!;
    expect(placed).not.toBeNull();
    expect(placed.markers).toBe(view.sightings.length - 2);
    expect(distance(cameraCenter(placed.pose), cameraCenter(pose))).toBeLessThan(0.002);
  });

  it('refuses a photo that shows a single marker', () => {
    const view = viewOf(A4, pose);
    expect(placeView(A4, { ...view, sightings: view.sightings.slice(0, 1) }, FOCAL)).toBeNull();
  });
});

describe('solveMat', () => {
  const ring = (pitchDeg: number, count: number, dist: number) =>
    Array.from({ length: count }, (_, i) => poseLookingAt((i * 360) / count + 5, pitchDeg, dist, [0, 0.03, 0]));
  const poses = [...ring(-35, 12, 0.45), ...ring(-60, 6, 0.4), ...ring(-20, 6, 0.5)];

  it('finds the shared lens and places every photo', () => {
    const views = poses.map((p, i) => viewOf(A4, p, 0.5, i + 1));
    const solution = solveMat(views)!;
    expect(solution.layout.paper).toBe('a4');
    expect(Math.abs(solution.focal - FOCAL) / FOCAL).toBeLessThan(0.02);
    solution.views.forEach((placed, i) => {
      expect(placed).not.toBeNull();
      expect(distance(cameraCenter(placed!.pose), cameraCenter(poses[i]))).toBeLessThan(0.006);
    });
  });

  it('returns null when no photo shows the mat', () => {
    expect(solveMat([{ width: W, height: H, sightings: [] }])).toBeNull();
  });

  it('gives cameras that project the mat where the photo shows it', () => {
    const cam = matCamera(poses[0], FOCAL, W, H);
    const corner = markerCorners(A4, A4.markers[2])[0];
    const q = projectMat(poses[0], FOCAL, corner)!;
    const hit = project(cam, ...corner)!;
    expect(hit.px).toBeCloseTo(q[0] * W + W / 2, 6);
    expect(hit.py).toBeCloseTo(q[1] * W + H / 2, 6);
  });
});

describe('finding the markers in a photo', () => {
  it('reads the printed markers and their corners within a pixel', () => {
    const pose = poseLookingAt(25, -40, 0.42, [0, 0.03, 0]);
    const photo = renderMatPhoto(A4, pose, FOCAL, 960, 720);
    const sightings = new MatDetector().detect(photo);
    const ids = new Set(A4.markers.map((m) => m.id));
    expect(sightings.length).toBeGreaterThanOrEqual(10);
    expect(sightings.every((s) => ids.has(s.id))).toBe(true);
    const side = 960;
    for (const s of sightings) {
      const truth = markerCorners(
        A4,
        A4.markers.find((m) => m.id === s.id)!,
      ).map((p) => projectMat(pose, FOCAL, p)!);
      s.corners.forEach(([x, y], k) => {
        expect(Math.abs(x - (truth[k][0] * side + 480))).toBeLessThan(1.2);
        expect(Math.abs(y - (truth[k][1] * side + 360))).toBeLessThan(1.2);
      });
    }
    const placed = placeView(A4, { width: 960, height: 720, sightings }, FOCAL)!;
    expect(distance(cameraCenter(placed.pose), cameraCenter(pose))).toBeLessThan(0.003);
  });

  it('still follows a blurred, noisy, dim preview from 80 cm at the preview size', () => {
    const height = (PREVIEW_SIDE * 3) / 4;
    const detector = new MatDetector();
    const tracker = new MatTracker();
    let placed = 0;
    for (let i = 0; i < 6; i++) {
      const pose = poseLookingAt(i * 60, -35, 0.8, [0, 0.03, 0]);
      const frame = phonePreview(renderMatPhoto(A4, pose, FOCAL, PREVIEW_SIDE, height), 2, 15);
      if (tracker.update({ width: PREVIEW_SIDE, height, sightings: detector.detect(frame) })) placed++;
    }
    expect(placed).toBe(6);
  }, 60_000);
});

describe('MatTracker', () => {
  it('follows the camera round the mat and learns the lens from tilted views', () => {
    const tracker = new MatTracker();
    expect(tracker.update({ width: W, height: H, sightings: [] })).toBeNull();
    let last = null;
    for (let i = 0; i < 8; i++)
      last = tracker.update(viewOf(A4, poseLookingAt(i * 45, -40, 0.45, [0, 0, 0]), 0.3, i + 3));
    expect(Math.abs(tracker.focal - FOCAL)).toBeLessThan(0.02);
    expect(last!.headingDeg).toBeCloseTo(315, 0);
    expect(last!.pitchDeg).toBeCloseTo(-40, 0);
  });
});

describe('scaleFromCenters', () => {
  it('gives meters per unit of another reconstruction, whatever its rotation and offset', () => {
    const mat: Vec3[] = [
      [0.3, 0.2, 0],
      [0, 0.25, 0.3],
      [-0.3, 0.3, 0],
      [0, 0.4, -0.2],
    ];
    // Another model: turned 90° about Y, 2.5 units per meter, moved.
    const pairs = mat.map((p) => ({ mat: p, model: [p[2] * 2.5 + 4, p[1] * 2.5 - 1, -p[0] * 2.5] as Vec3 }));
    expect(scaleFromCenters(pairs)).toBeCloseTo(0.4, 9);
    expect(scaleFromCenters(pairs.slice(0, 2))).toBeNull();
  });
});

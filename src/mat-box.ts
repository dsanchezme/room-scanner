import { project, type Camera, type Mask, type Vec3 } from './hull';

/**
 * The object's box on the scan mat, and its place in each photo. With exact cameras the object
 * is a 3D thing, not a guess per photo: the box round what most outlines agree on, drawn into
 * every photo, says where the object can be. An outline mostly outside it is of something else
 * (a neighbour, the hand, a shadow); one that only spills over is cut back to it.
 */

export interface Box3 {
  min: Vec3;
  max: Vec3;
}

/**
 * The box round voxel centers (x y z interleaved, `step` apart), grown by half a voxel and
 * `pad`, and never below `floorY`. Null when there are no voxels.
 */
export function boxOfVoxels(voxels: Float32Array, step: number, pad: number, floorY = -Infinity): Box3 | null {
  if (!voxels.length) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let p = 0; p < voxels.length; p += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], voxels[p + k]);
      max[k] = Math.max(max[k], voxels[p + k]);
    }
  }
  const grow = step / 2 + pad;
  return {
    min: [min[0] - grow, Math.max(min[1] - grow, floorY), min[2] - grow],
    max: [max[0] + grow, max[1] + grow, max[2] + grow],
  };
}

/** The convex hull of 2D points, counter-clockwise (monotone chain). */
export function convexHull(points: readonly [number, number][]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/**
 * The box drawn into a `width × height` view of `cam` (pixels of the outline). When a corner is
 * behind the camera the box cannot be drawn simply, and the whole view counts.
 */
export function boxMask(box: Box3, cam: Camera, width: number, height: number): Mask {
  const data = new Uint8Array(width * height);
  const corners: [number, number][] = [];
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        const at = project(cam, x, y, z);
        if (!at) return { width, height, data: data.fill(1) };
        corners.push([(at.px * width) / cam.width, (at.py * height) / cam.height]);
      }
    }
  }
  const hull = convexHull(corners);
  const n = hull.length;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let inside = n >= 3;
      for (let i = 0; i < n && inside; i++) {
        const [ax, ay] = hull[i];
        const [bx, by] = hull[(i + 1) % n];
        if ((bx - ax) * (py - ay) - (by - ay) * (px - ax) < 0) inside = false;
      }
      if (inside) data[y * width + x] = 1;
    }
  }
  return { width, height, data };
}

/** The outline cut back to `region`, and the share of it that was outside (0 for an empty outline). */
export function fitToRegion(mask: Mask, region: Mask): { mask: Mask; outside: number } {
  const data = new Uint8Array(mask.data.length);
  let total = 0;
  let out = 0;
  for (let p = 0; p < data.length; p++) {
    if (!mask.data[p]) continue;
    total++;
    if (region.data[p]) data[p] = 1;
    else out++;
  }
  return { mask: { ...mask, data }, outside: total ? out / total : 0 };
}

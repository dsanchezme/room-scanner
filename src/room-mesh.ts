import { wallFrame, type WallRect } from './room-texture';

/**
 * The geometry of a room made on the phone: each wall a rectangle with its doors and windows cut
 * out, and the floor and the ceiling as the outline. Faces show from inside the room only, as
 * the viewer expects (`viewer3d.ts`). Pure.
 */

export interface PartGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

/** A hole in a wall: from `offset` to `offset + width` along it, `bottom` to `top` above the floor (meters). */
export interface WallHole {
  offset: number;
  width: number;
  bottom: number;
  top: number;
}

/**
 * A wall seen from the room: the rectangle cut into pieces along every hole's sides, keeping the
 * pieces outside the holes. Texture coordinates run along the wall (u) and down from its top (v).
 */
export function wallGeometry(wall: WallRect, holes: readonly WallHole[]): PartGeometry {
  const { d, length, inward } = wallFrame(wall);
  const H = wall.height;
  const clean = holes
    .map((h) => ({
      s0: Math.max(0, h.offset),
      s1: Math.min(length, h.offset + h.width),
      y0: Math.max(0, h.bottom),
      y1: Math.min(H, h.top),
    }))
    .filter((h) => h.s1 > h.s0 && h.y1 > h.y0);
  const ss = [...new Set([0, length, ...clean.flatMap((h) => [h.s0, h.s1])])].sort((a, b) => a - b);
  const ys = [...new Set([0, H, ...clean.flatMap((h) => [h.y0, h.y1])])].sort((a, b) => a - b);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const vertex = (s: number, y: number) => {
    positions.push(wall.a[0] + d[0] * s, y, wall.a[1] + d[1] * s);
    uvs.push(s / length, 1 - y / H);
    return positions.length / 3 - 1;
  };
  for (let i = 0; i + 1 < ss.length; i++) {
    for (let j = 0; j + 1 < ys.length; j++) {
      const [s0, s1, y0, y1] = [ss[i], ss[i + 1], ys[j], ys[j + 1]];
      const ms = (s0 + s1) / 2;
      const my = (y0 + y1) / 2;
      if (clean.some((h) => ms > h.s0 && ms < h.s1 && my > h.y0 && my < h.y1)) continue;
      const a = vertex(s0, y0);
      const b = vertex(s1, y0);
      const c = vertex(s1, y1);
      const e = vertex(s0, y1);
      // (b − a) × (c − a) points along d × up, which is the inward normal: front faces the room.
      indices.push(a, b, c, a, c, e);
    }
  }
  const count = positions.length / 3;
  const normals = new Float32Array(count * 3);
  for (let k = 0; k < count; k++) normals.set([inward[0], 0, inward[1]], k * 3);
  return {
    positions: Float32Array.from(positions),
    normals,
    uvs: Float32Array.from(uvs),
    indices: Uint32Array.from(indices),
  };
}

/**
 * What fills a hole in a wall (a door's leaf, a window's glass): a rectangle facing the room,
 * `recess` meters back from the wall's face, so it reads as set in the opening.
 */
export function panelGeometry(wall: WallRect, hole: WallHole, recess = 0.03): PartGeometry {
  const { d, length, inward } = wallFrame(wall);
  const [s0, s1] = [Math.max(0, hole.offset), Math.min(length, hole.offset + hole.width)];
  const [y0, y1] = [Math.max(0, hole.bottom), Math.min(wall.height, hole.top)];
  if (s1 <= s0 || y1 <= y0) {
    return {
      positions: new Float32Array(),
      normals: new Float32Array(),
      uvs: new Float32Array(),
      indices: new Uint32Array(),
    };
  }
  const at = (s: number, y: number) => [
    wall.a[0] + d[0] * s - inward[0] * recess,
    y,
    wall.a[1] + d[1] * s - inward[1] * recess,
  ];
  return {
    positions: Float32Array.from([...at(s0, y0), ...at(s1, y0), ...at(s1, y1), ...at(s0, y1)]),
    normals: Float32Array.from([0, 1, 2, 3].flatMap(() => [inward[0], 0, inward[1]])),
    uvs: Float32Array.from([0, 1, 1, 1, 1, 0, 0, 0]),
    // As the wall's pieces: front faces the room.
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  };
}

/** Triangles of a simple counter-clockwise polygon (x z) by ear clipping, as index triples. */
export function triangulatePolygon(poly: readonly (readonly [number, number])[]): number[] {
  const n = poly.length;
  if (n < 3) return [];
  const left = Array.from({ length: n }, (_, i) => i);
  const cross = (o: number, a: number, b: number) =>
    (poly[a][0] - poly[o][0]) * (poly[b][1] - poly[o][1]) - (poly[a][1] - poly[o][1]) * (poly[b][0] - poly[o][0]);
  const inTriangle = (p: number, a: number, b: number, c: number) =>
    cross(a, b, p) >= -1e-12 && cross(b, c, p) >= -1e-12 && cross(c, a, p) >= -1e-12;
  const out: number[] = [];
  let guard = 0;
  while (left.length > 3 && guard++ < n * n) {
    let clipped = false;
    for (let k = 0; k < left.length; k++) {
      const a = left[(k + left.length - 1) % left.length];
      const b = left[k];
      const c = left[(k + 1) % left.length];
      if (cross(a, b, c) <= 1e-12) continue; // reflex or straight
      const blocked = left.some((p) => p !== a && p !== b && p !== c && inTriangle(p, a, b, c));
      if (blocked) continue;
      out.push(a, b, c);
      left.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (left.length === 3) out.push(left[0], left[1], left[2]);
  return out;
}

/**
 * The floor (`facing` up, at y) or the ceiling (facing down) over a counter-clockwise outline.
 * The picture covers the outline's bounding box from (x0, z0), `sizeX × sizeZ` meters, its rows
 * running along +Z.
 */
export function flatGeometry(
  outline: readonly [number, number][],
  y: number,
  facing: 'up' | 'down',
  box: { x0: number; z0: number; sizeX: number; sizeZ: number },
): PartGeometry {
  const triangles = triangulatePolygon(outline);
  const positions = new Float32Array(outline.length * 3);
  const uvs = new Float32Array(outline.length * 2);
  const normals = new Float32Array(outline.length * 3);
  outline.forEach(([x, z], k) => {
    positions.set([x, y, z], k * 3);
    uvs.set([(x - box.x0) / box.sizeX, (z - box.z0) / box.sizeZ], k * 2);
    normals.set([0, facing === 'up' ? 1 : -1, 0], k * 3);
  });
  // Counter-clockwise in x z faces down (−Y); the floor is seen from above, so its turn is reversed.
  const indices = Uint32Array.from(triangles);
  if (facing === 'up') {
    for (let k = 0; k < indices.length; k += 3) [indices[k + 1], indices[k + 2]] = [indices[k + 2], indices[k + 1]];
  }
  return { positions, normals, uvs, indices };
}

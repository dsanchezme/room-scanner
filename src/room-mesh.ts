import { archCurve, PLAN } from './floor-plan';
import { wallFrame, wallTopAt, type WallRect } from './room-texture';

/**
 * The geometry of a room made on the phone: each wall a rectangle with its doors, windows and
 * arches cut out (a trapezoid under a sloping ceiling; a round-topped arch cut along its curve),
 * and the floor and the ceiling as the outline (the ceiling at each corner's height when it
 * slopes). Faces show from inside the room only, as the viewer expects (`viewer3d.ts`). Pure.
 */

export interface PartGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

/** Several geometries as one (one part, one material): a column's four faces. */
export function mergeGeometry(parts: readonly PartGeometry[]): PartGeometry {
  const total = (key: 'positions' | 'normals' | 'uvs' | 'indices') => parts.reduce((n, g) => n + g[key].length, 0);
  const merged: PartGeometry = {
    positions: new Float32Array(total('positions')),
    normals: new Float32Array(total('normals')),
    uvs: new Float32Array(total('uvs')),
    indices: new Uint32Array(total('indices')),
  };
  let [p, u, i] = [0, 0, 0];
  for (const g of parts) {
    merged.positions.set(g.positions, p);
    merged.normals.set(g.normals, p);
    merged.uvs.set(g.uvs, u);
    merged.indices.set(
      g.indices.map((k) => k + p / 3),
      i,
    );
    [p, u, i] = [p + g.positions.length, u + g.uvs.length, i + g.indices.length];
  }
  return merged;
}

/**
 * A hole in a wall: from `offset` to `offset + width` along it, `bottom` to `top` above the floor
 * (meters). `rise`, for a round-topped arch: its top is the arc (`archCurve`) rising that much
 * from the springing line (`top − rise`) to the crown (`top`).
 */
export interface WallHole {
  offset: number;
  width: number;
  bottom: number;
  top: number;
  rise?: number;
}

/** A point on a wall: s meters along it, y meters above the floor. */
type WallPoint = [number, number];

/**
 * The part of a convex polygon on a wall where `over` is not positive (Sutherland–Hodgman
 * against a line: `over` is linear over the polygon).
 */
function clipTo(poly: readonly WallPoint[], over: (p: WallPoint) => number): WallPoint[] {
  const out: WallPoint[] = [];
  for (let k = 0; k < poly.length; k++) {
    const [p, q] = [poly[k], poly[(k + 1) % poly.length]];
    const [fp, fq] = [over(p), over(q)];
    if (fp <= 1e-9) out.push(p);
    if ((fp < -1e-9 && fq > 1e-9) || (fp > 1e-9 && fq < -1e-9)) {
      const t = fp / (fp - fq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out.length >= 3 ? out : [];
}

/** The part of a convex polygon on a wall that lies under the wall's top (level or sloping). */
const underTop = (poly: readonly WallPoint[], wall: WallRect) => clipTo(poly, (p) => p[1] - wallTopAt(wall, p[0]));

/** A hole kept within its wall, with its top as a line from point to point along it (meters). */
interface CleanHole {
  s0: number;
  s1: number;
  y0: number;
  /** The top from near side to far side: two points for a flat top, the arc's points for a round one. */
  top: WallPoint[];
}

/** The holes within the wall (`length` long, `H` high), each top as points along it (`archCurve`). */
function cleanHoles(holes: readonly WallHole[], length: number, H: number): CleanHole[] {
  return holes.flatMap((h) => {
    const [s0, s1] = [Math.max(0, h.offset), Math.min(length, h.offset + h.width)];
    const y0 = Math.max(0, h.bottom);
    const rise = h.rise ?? 0;
    if (s1 <= s0 || Math.min(H, h.top) <= y0) return [];
    if (rise < PLAN.minRiseM) {
      const y1 = Math.min(H, h.top);
      return [
        {
          s0,
          s1,
          y0,
          top: [
            [s0, y1],
            [s1, y1],
          ] as WallPoint[],
        },
      ];
    }
    // The arc over the whole opening, then kept within the wall's length; points above the wall
    // need no cut, as the wall's own top cuts there.
    const arc = archCurve(h.offset, h.offset + h.width, h.top - rise, rise).reverse();
    const top = arc.filter(([s]) => s > s0 + 1e-9 && s < s1 - 1e-9);
    const yAt = (s: number) => {
      for (let k = 0; k + 1 < arc.length; k++) {
        const [p, q] = [arc[k], arc[k + 1]];
        if (s >= p[0] - 1e-9 && s <= q[0] + 1e-9)
          return q[0] > p[0] ? p[1] + ((s - p[0]) * (q[1] - p[1])) / (q[0] - p[0]) : p[1];
      }
      return h.top - rise;
    };
    return [{ s0, s1, y0, top: [[s0, yAt(s0)], ...top, [s1, yAt(s1)]] as WallPoint[] }];
  });
}

/**
 * A wall seen from the room: the rectangle cut into pieces along every hole's sides, bottom and
 * top, keeping the pieces outside the holes, each cut along a sloping top. A round-topped hole
 * also cuts the wall at each point of its arc, so between two of them its top is a straight
 * line: the pieces over it are cut along that line and stay convex. Texture coordinates run
 * along the wall (u) and down from its highest point (v).
 */
export function wallGeometry(wall: WallRect, holes: readonly WallHole[]): PartGeometry {
  const { d, length, inward } = wallFrame(wall);
  const H = wall.height;
  const clean = cleanHoles(holes, length, H);
  const ss = [...new Set([0, length, ...clean.flatMap((h) => h.top.map((p) => p[0]))])].sort((a, b) => a - b);
  // A hole's bottom splits the pieces below it from those beside it; its top's ends (a flat top,
  // or a round one's springing line) keep plain walls in plain rectangles.
  const ys = [
    ...new Set([0, H, ...clean.flatMap((h) => [h.y0, Math.min(H, h.top[0][1]), Math.min(H, h.top.at(-1)![1])])]),
  ].sort((a, b) => a - b);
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
      let piece: WallPoint[] = [
        [s0, y0],
        [s1, y0],
        [s1, y1],
        [s0, y1],
      ];
      // Each hole across this column, from its bottom up: only what lies above its top stays.
      for (const h of clean) {
        if (!piece.length || ms <= h.s0 || ms >= h.s1 || (y0 + y1) / 2 <= h.y0) continue;
        const k = h.top.findIndex((p, n) => n + 1 < h.top.length && ms > p[0] && ms < h.top[n + 1][0]);
        if (k < 0) continue;
        const [p, q] = [h.top[k], h.top[k + 1]];
        const topAt = (s: number) => p[1] + ((s - p[0]) * (q[1] - p[1])) / (q[0] - p[0]);
        piece = clipTo(piece, (v) => topAt(v[0]) - v[1]);
      }
      if (!piece.length) continue;
      piece = underTop(piece, wall);
      // Counter-clockwise on the wall (s right, y up): (b − a) × (c − a) points along d × up,
      // the inward normal, so the front faces the room. A fan, as the piece is convex.
      const ids = piece.map(([s, y]) => vertex(s, y));
      for (let k = 1; k + 1 < ids.length; k++) indices.push(ids[0], ids[k], ids[k + 1]);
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
 * `recess` meters back from the wall's face, so it reads as set in the opening; cut along a
 * sloping wall's top.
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
  const piece = underTop(
    [
      [s0, y0],
      [s1, y0],
      [s1, y1],
      [s0, y1],
    ],
    wall,
  );
  const at = ([s, y]: WallPoint) => [
    wall.a[0] + d[0] * s - inward[0] * recess,
    y,
    wall.a[1] + d[1] * s - inward[1] * recess,
  ];
  return {
    positions: Float32Array.from(piece.flatMap(at)),
    normals: Float32Array.from(piece.flatMap(() => [inward[0], 0, inward[1]])),
    uvs: Float32Array.from(piece.flatMap(([s, y]) => [(s - s0) / (s1 - s0), (y1 - y) / (y1 - y0)])),
    // As the wall's pieces: front faces the room.
    indices: Uint32Array.from(piece.slice(2).flatMap((_, k) => [0, k + 1, k + 2])),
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
 * `y` is one height, or one per point of the outline for a sloping ceiling: then each triangle
 * of the outline is flat between its corners' heights. The picture covers the outline's bounding
 * box from (x0, z0), `sizeX × sizeZ` meters, its rows running along +Z.
 */
export function flatGeometry(
  outline: readonly [number, number][],
  y: number | readonly number[],
  facing: 'up' | 'down',
  box: { x0: number; z0: number; sizeX: number; sizeZ: number },
): PartGeometry {
  const triangles = triangulatePolygon(outline);
  const yAt = (k: number) => (typeof y === 'number' ? y : y[k]);
  const positions = new Float32Array(outline.length * 3);
  const uvs = new Float32Array(outline.length * 2);
  outline.forEach(([x, z], k) => {
    positions.set([x, yAt(k), z], k * 3);
    uvs.set([(x - box.x0) / box.sizeX, (z - box.z0) / box.sizeZ], k * 2);
  });
  // Counter-clockwise in x z faces down (−Y); the floor is seen from above, so its turn is reversed.
  const indices = Uint32Array.from(triangles);
  if (facing === 'up') {
    for (let k = 0; k < indices.length; k += 3) [indices[k + 1], indices[k + 2]] = [indices[k + 2], indices[k + 1]];
  }
  return { positions, normals: vertexNormals(positions, indices), uvs, indices };
}

/** Each vertex's normal: the area-weighted mean of its triangles' (front-facing) normals. */
function vertexNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  const p = (i: number) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  for (let k = 0; k < indices.length; k += 3) {
    const [ia, ib, ic] = [indices[k], indices[k + 1], indices[k + 2]];
    const [a, b, c] = [p(ia), p(ib), p(ic)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const i of [ia, ib, ic]) for (let e = 0; e < 3; e++) normals[i * 3 + e] += n[e];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    for (let e = 0; e < 3; e++) normals[i + e] = normals[i + e] / length + 0;
  }
  return normals;
}

/**
 * A sloping ceiling's height at any point inside the outline: the heights at the corners
 * (`heights`, one per outline point) spread across the triangles of the outline, as
 * `flatGeometry` draws it. Outside every triangle (on an edge, by rounding), the nearest corner's.
 * The outline may run either way round.
 */
export function heightOver(
  outline: readonly [number, number][],
  heights: readonly number[],
): (x: number, z: number) => number {
  let area = 0;
  outline.forEach((p, k) => {
    const q = outline[(k + 1) % outline.length];
    area += p[0] * q[1] - q[0] * p[1];
  });
  // Ear clipping wants counter-clockwise; the triangles index the outline as given.
  const n = outline.length;
  const triangles =
    area >= 0 ? triangulatePolygon(outline) : triangulatePolygon([...outline].reverse()).map((i) => n - 1 - i);
  return (x, z) => {
    for (let k = 0; k < triangles.length; k += 3) {
      const [a, b, c] = [triangles[k], triangles[k + 1], triangles[k + 2]];
      const [pa, pb, pc] = [outline[a], outline[b], outline[c]];
      const det = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
      if (Math.abs(det) < 1e-12) continue;
      const wa = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (z - pc[1])) / det;
      const wb = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (z - pc[1])) / det;
      const wc = 1 - wa - wb;
      if (wa >= -1e-9 && wb >= -1e-9 && wc >= -1e-9) return wa * heights[a] + wb * heights[b] + wc * heights[c];
    }
    let nearest = 0;
    outline.forEach((p, k) => {
      const q = outline[nearest];
      if (Math.hypot(p[0] - x, p[1] - z) < Math.hypot(q[0] - x, q[1] - z)) nearest = k;
    });
    return heights[nearest];
  };
}

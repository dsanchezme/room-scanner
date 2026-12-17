import { voxelCenter, type Grid } from './hull';

/**
 * Turns the hull's voxel field into a triangle mesh, for processing on the phone. Pure.
 *
 * Surface nets: one vertex inside every voxel cell the surface crosses (the mean of where the
 * surface crosses the cell's edges), joined into quads across every crossed edge. It gives a
 * closed, evenly spaced mesh with fewer, better shaped triangles than marching cubes, which suits
 * a light model; Taubin smoothing then takes the voxel steps off without shrinking it.
 */

export interface TriangleMesh {
  /** x y z per vertex. */
  positions: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  indices: Uint32Array;
}

/**
 * The surface where `field` (indexed x + n·(y + n·z), as `carve` returns it) crosses `iso`.
 * Outside the grid counts as empty, so the mesh is always closed.
 */
export function surfaceNets(field: Float32Array, grid: Grid, iso: number): TriangleMesh {
  const { n } = grid;
  const p = n + 2; // points per axis, with an empty border
  const value = (i: number, j: number, k: number) =>
    i < 1 || j < 1 || k < 1 || i > n || j > n || k > n ? 0 : field[i - 1 + n * (j - 1 + n * (k - 1))];
  const coord = Float64Array.from({ length: p }, (_, i) => voxelCenter(grid, i - 1));

  const c = p - 1; // cells per axis
  const cellVertex = new Int32Array(c * c * c).fill(-1);
  const positions: number[] = [];
  const corner = new Float64Array(8);
  for (let k = 0; k < c; k++) {
    for (let j = 0; j < c; j++) {
      for (let i = 0; i < c; i++) {
        let inside = 0;
        for (let b = 0; b < 8; b++) {
          corner[b] = value(i + (b & 1), j + ((b >> 1) & 1), k + ((b >> 2) & 1));
          if (corner[b] >= iso) inside |= 1 << b;
        }
        if (inside === 0 || inside === 255) continue;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let count = 0;
        // The 12 edges: corner pairs that differ in one bit.
        for (let b = 0; b < 8; b++) {
          for (const bit of [1, 2, 4]) {
            if (b & bit) continue;
            const e = b | bit;
            if (((inside >> b) & 1) === ((inside >> e) & 1)) continue;
            const t = (iso - corner[b]) / (corner[e] - corner[b]);
            const at = (bb: number, axisBit: number) => ((bb & axisBit) !== 0 ? 1 : 0);
            sx += at(b, 1) + (bit === 1 ? t : 0);
            sy += at(b, 2) + (bit === 2 ? t : 0);
            sz += at(b, 4) + (bit === 4 ? t : 0);
            count++;
          }
        }
        const step = coord[1] - coord[0];
        cellVertex[i + c * (j + c * k)] = positions.length / 3;
        positions.push(coord[i] + (sx / count) * step, coord[j] + (sy / count) * step, coord[k] + (sz / count) * step);
      }
    }
  }

  const indices: number[] = [];
  const cellAt = (q: number[]) => cellVertex[q[0] + c * (q[1] + c * q[2])];
  for (let k = 1; k < p; k++) {
    for (let j = 1; j < p; j++) {
      for (let i = 1; i < p; i++) {
        const here = [i, j, k];
        const inHere = value(i, j, k) >= iso;
        for (let a = 0; a < 3; a++) {
          const there = [...here];
          there[a]++;
          if (there[a] >= p) continue;
          if (inHere === value(there[0], there[1], there[2]) >= iso) continue;
          const u = (a + 1) % 3;
          const v = (a + 2) % 3;
          // The four cells around the edge, counter-clockwise seen from +a.
          const quad = [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
          ].map(([su, sv]) => {
            const q = [...here];
            q[u] += su - 1;
            q[v] += sv - 1;
            return cellAt(q);
          });
          if (quad.some((x) => x < 0)) continue;
          // Outward is towards the empty end of the edge.
          const [q0, q1, q2, q3] = inHere ? quad : [quad[0], quad[3], quad[2], quad[1]];
          indices.push(q0, q1, q2, q0, q2, q3);
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Each vertex's neighbours along the triangles' edges, as offsets into one list (CSR). */
function neighbours(vertexCount: number, indices: Uint32Array): { start: Uint32Array; list: Uint32Array } {
  const sets = Array.from({ length: vertexCount }, () => new Set<number>());
  for (let t = 0; t < indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e];
      const b = indices[t + ((e + 1) % 3)];
      sets[a].add(b);
      sets[b].add(a);
    }
  }
  const start = new Uint32Array(vertexCount + 1);
  sets.forEach((s, i) => (start[i + 1] = start[i] + s.size));
  const list = new Uint32Array(start[vertexCount]);
  sets.forEach((s, i) => list.set([...s], start[i]));
  return { start, list };
}

/** Taubin smoothing (λ|μ): removes the voxel steps while keeping the volume. Returns new positions. */
export function smooth(mesh: TriangleMesh, iterations = 4, lambda = 0.5, mu = -0.53): Float32Array {
  const count = mesh.positions.length / 3;
  const { start, list } = neighbours(count, mesh.indices);
  let pos = Float32Array.from(mesh.positions);
  for (let it = 0; it < iterations * 2; it++) {
    const factor = it % 2 === 0 ? lambda : mu;
    const next = new Float32Array(pos.length);
    for (let v = 0; v < count; v++) {
      const from = start[v];
      const to = start[v + 1];
      for (let a = 0; a < 3; a++) {
        if (to === from) {
          next[v * 3 + a] = pos[v * 3 + a];
          continue;
        }
        let mean = 0;
        for (let q = from; q < to; q++) mean += pos[list[q] * 3 + a];
        mean /= to - from;
        next[v * 3 + a] = pos[v * 3 + a] + factor * (mean - pos[v * 3 + a]);
      }
    }
    pos = next;
  }
  return pos;
}

/** Unit normal per vertex: the area-weighted mean of its triangles' normals. */
export function vertexNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      normals[v] += nx;
      normals[v + 1] += ny;
      normals[v + 2] += nz;
    }
  }
  for (let v = 0; v < normals.length; v += 3) {
    const len = Math.hypot(normals[v], normals[v + 1], normals[v + 2]) || 1;
    normals[v] /= len;
    normals[v + 1] /= len;
    normals[v + 2] /= len;
  }
  return normals;
}

/** Signed volume enclosed by a closed mesh: positive when its triangles face outwards. */
export function signedVolume(positions: Float32Array, indices: Uint32Array): number {
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    volume +=
      (positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]) -
        positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c]) +
        positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])) /
      6;
  }
  return volume;
}

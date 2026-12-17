import { describe, expect, it } from 'vitest';
import { voxelCenter, type Grid } from '../src/hull';
import { signedVolume, smooth, surfaceNets, vertexNormals } from '../src/mesh';

/** A field that is 1 inside a ball of radius `r` and falls off linearly across one voxel. */
function ballField(grid: Grid, r: number): Float32Array {
  const { n } = grid;
  const step = (2 * grid.half) / n;
  const field = new Float32Array(n * n * n);
  for (let k = 0; k < n; k++)
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(voxelCenter(grid, i), voxelCenter(grid, j), voxelCenter(grid, k));
        field[i + n * (j + n * k)] = Math.min(1, Math.max(0, 0.5 + (r - d) / step));
      }
  return field;
}

describe('surfaceNets', () => {
  const grid = { n: 24, half: 1 };
  const mesh = surfaceNets(ballField(grid, 0.6), grid, 0.5);

  it('wraps a ball in a closed mesh facing outwards', () => {
    expect(mesh.indices.length % 3).toBe(0);
    // Every edge is shared by exactly two triangles in opposite directions: closed and consistent.
    const edges = new Map<string, number>();
    for (let t = 0; t < mesh.indices.length; t += 3)
      for (let e = 0; e < 3; e++) {
        const key = `${mesh.indices[t + e]}>${mesh.indices[t + ((e + 1) % 3)]}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    for (const [key, count] of edges) {
      const [a, b] = key.split('>');
      expect(count).toBe(1);
      expect(edges.get(`${b}>${a}`)).toBe(1);
    }
    const volume = signedVolume(mesh.positions, mesh.indices);
    expect(volume).toBeGreaterThan(0);
    expect(volume).toBeCloseTo((4 / 3) * Math.PI * 0.6 ** 3, 1);
  });

  it('puts the vertices on the surface', () => {
    for (let v = 0; v < mesh.positions.length; v += 3) {
      const d = Math.hypot(mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2]);
      expect(Math.abs(d - 0.6)).toBeLessThan(0.05);
    }
  });

  it('smooths without shrinking and gives outward normals', () => {
    const positions = smooth(mesh);
    expect(signedVolume(positions, mesh.indices)).toBeCloseTo(signedVolume(mesh.positions, mesh.indices), 1);
    const normals = vertexNormals(positions, mesh.indices);
    for (let v = 0; v < positions.length; v += 3) {
      const d = Math.hypot(positions[v], positions[v + 1], positions[v + 2]);
      const radial =
        (positions[v] * normals[v] + positions[v + 1] * normals[v + 1] + positions[v + 2] * normals[v + 2]) / d;
      expect(radial).toBeGreaterThan(0.9);
    }
  });

  it('returns an empty mesh for an empty field', () => {
    const empty = surfaceNets(new Float32Array(8), { n: 2, half: 1 }, 0.5);
    expect(empty.positions.length).toBe(0);
    expect(empty.indices.length).toBe(0);
  });
});

import { writeGlb, type GltfJson } from './glb';

/**
 * Writes one colored triangle mesh as a GLB (binary glTF 2.0), for models made on the phone.
 * Colors are per vertex (`COLOR_0`) and the material is unlit (`KHR_materials_unlit`): the
 * colors come from the photos, which already hold the light of the place, as the viewer shows
 * the PC engine's photo textures. Pure.
 */

export interface ColoredMesh {
  /** x y z per vertex, meters. */
  positions: Float32Array;
  /** Unit normal per vertex. */
  normals: Float32Array;
  /** r g b per vertex, 0–255, sRGB as in the photos. */
  colors: Uint8Array;
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  indices: Uint32Array;
}

const FLOAT = 5126;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

/** sRGB byte → linear 0–1, as the glTF spec defines vertex colors. */
const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function bounds(positions: Float32Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], positions[i + a]);
      max[a] = Math.max(max[a], positions[i + a]);
    }
  }
  return { min, max };
}

export function meshGlb(
  mesh: ColoredMesh,
  options: { name: string; generator: string; extras: Record<string, unknown> },
): Uint8Array {
  const count = mesh.positions.length / 3;
  if (!count || mesh.normals.length !== count * 3 || mesh.colors.length !== count * 3 || !mesh.indices.length) {
    throw new Error('Mesh is empty or its attributes do not match');
  }
  // glTF vertex colors are linear, photos are sRGB: convert, or the viewer shows them washed out.
  const linear = new Float32Array(count * 3);
  for (let i = 0; i < linear.length; i++) linear[i] = SRGB_TO_LINEAR[mesh.colors[i]];
  const parts = [
    new Uint8Array(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength),
    new Uint8Array(mesh.normals.buffer, mesh.normals.byteOffset, mesh.normals.byteLength),
    new Uint8Array(linear.buffer),
    new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength),
  ];
  const offsets: number[] = [];
  let length = 0;
  for (const part of parts) {
    offsets.push(length);
    length += part.byteLength + ((4 - (part.byteLength % 4)) % 4);
  }
  const bin = new Uint8Array(length);
  parts.forEach((part, i) => bin.set(part, offsets[i]));
  const targets = [ARRAY_BUFFER, ARRAY_BUFFER, ARRAY_BUFFER, ELEMENT_ARRAY_BUFFER];

  const json: GltfJson = {
    asset: { version: '2.0', generator: options.generator },
    extensionsUsed: ['KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: options.name, mesh: 0 }],
    meshes: [
      {
        name: options.name,
        primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0, mode: 4 }],
      },
    ],
    materials: [
      {
        name: 'photo colors',
        pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 },
        extensions: { KHR_materials_unlit: {} },
      },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: parts.map((part, i) => ({
      buffer: 0,
      byteOffset: offsets[i],
      byteLength: part.byteLength,
      target: targets[i],
    })),
    accessors: [
      { bufferView: 0, componentType: FLOAT, count, type: 'VEC3', ...bounds(mesh.positions) },
      { bufferView: 1, componentType: FLOAT, count, type: 'VEC3' },
      { bufferView: 2, componentType: FLOAT, count, type: 'VEC3' },
      { bufferView: 3, componentType: UNSIGNED_INT, count: mesh.indices.length, type: 'SCALAR' },
    ],
    extras: options.extras,
  };
  return writeGlb({ json, bin });
}

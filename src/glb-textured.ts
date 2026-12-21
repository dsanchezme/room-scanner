import { writeGlb, type GltfJson } from './glb';

/**
 * Writes textured triangle meshes as one GLB (binary glTF 2.0), for rooms made on the phone: each
 * part (a wall, the floor, the ceiling) has its own picture, embedded as PNG. The material is
 * unlit (`KHR_materials_unlit`) because the pictures come from photos, which already hold the
 * light of the place, as the viewer shows the PC engine's textures. Pure.
 */

export interface TexturedPart {
  name: string;
  /** x y z per vertex, meters. */
  positions: Float32Array;
  /** Unit normal per vertex. */
  normals: Float32Array;
  /** u v per vertex (0–1, v down from the top of the picture). */
  uvs: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from the side that shows. */
  indices: Uint32Array;
  /** The part's picture, a PNG file. */
  png: Uint8Array;
  /**
   * How opaque it is (0–1), for a part the light comes through (a translucent roof): blended,
   * and drawn from both sides. Missing for an opaque part.
   */
  opacity?: number;
}

const FLOAT = 5126;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const LINEAR = 9729;
const CLAMP_TO_EDGE = 33071;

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

const bytesOf = (a: Float32Array | Uint32Array | Uint8Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

export function texturedGlb(
  parts: readonly TexturedPart[],
  options: { name: string; generator: string; extras: Record<string, unknown> },
): Uint8Array {
  const usable = parts.filter((p) => p.indices.length && p.positions.length);
  if (!usable.length) throw new Error('Nothing to write: every part is empty');
  const chunks: Uint8Array[] = [];
  const views: { buffer: 0; byteOffset: number; byteLength: number; target?: number }[] = [];
  let length = 0;
  const addView = (bytes: Uint8Array, target?: number) => {
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    chunks.push(bytes);
    length += bytes.byteLength + ((4 - (bytes.byteLength % 4)) % 4);
    return views.length - 1;
  };
  const accessors: Record<string, unknown>[] = [];
  const primitives: Record<string, unknown>[] = [];
  const materials: Record<string, unknown>[] = [];
  const images: Record<string, unknown>[] = [];
  const textures: Record<string, unknown>[] = [];
  for (const [k, part] of usable.entries()) {
    const count = part.positions.length / 3;
    if (part.normals.length !== count * 3 || part.uvs.length !== count * 2) {
      throw new Error(`The attributes of part ${part.name} do not match`);
    }
    const base = accessors.length;
    accessors.push(
      {
        bufferView: addView(bytesOf(part.positions), ARRAY_BUFFER),
        componentType: FLOAT,
        count,
        type: 'VEC3',
        ...bounds(part.positions),
      },
      { bufferView: addView(bytesOf(part.normals), ARRAY_BUFFER), componentType: FLOAT, count, type: 'VEC3' },
      { bufferView: addView(bytesOf(part.uvs), ARRAY_BUFFER), componentType: FLOAT, count, type: 'VEC2' },
      {
        bufferView: addView(bytesOf(part.indices), ELEMENT_ARRAY_BUFFER),
        componentType: UNSIGNED_INT,
        count: part.indices.length,
        type: 'SCALAR',
      },
    );
    images.push({ bufferView: addView(part.png), mimeType: 'image/png', name: part.name });
    textures.push({ source: k, sampler: 0 });
    const see = part.opacity != null && part.opacity < 1;
    materials.push({
      name: part.name,
      pbrMetallicRoughness: {
        baseColorTexture: { index: k },
        ...(see ? { baseColorFactor: [1, 1, 1, Math.max(0, part.opacity!)] } : {}),
        metallicFactor: 0,
        roughnessFactor: 1,
      },
      ...(see ? { alphaMode: 'BLEND', doubleSided: true } : {}),
      extensions: { KHR_materials_unlit: {} },
    });
    primitives.push({
      attributes: { POSITION: base, NORMAL: base + 1, TEXCOORD_0: base + 2 },
      indices: base + 3,
      material: k,
      mode: 4,
    });
  }
  const bin = new Uint8Array(length);
  chunks.forEach((chunk, i) => bin.set(chunk, views[i].byteOffset));
  const json: GltfJson = {
    asset: { version: '2.0', generator: options.generator },
    extensionsUsed: ['KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: options.name, mesh: 0 }],
    meshes: [{ name: options.name, primitives }],
    materials,
    textures,
    images,
    samplers: [{ magFilter: LINEAR, minFilter: LINEAR, wrapS: CLAMP_TO_EDGE, wrapT: CLAMP_TO_EDGE }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: views,
    accessors,
    extras: options.extras,
  };
  return writeGlb({ json, bin });
}

import { describe, expect, it } from 'vitest';
import { cropTriangles, readGlb, writeGlb, type Glb } from '../src/glb';

/**
 * A small textured scene like OpenMVS writes: one mesh with two triangles (one on each side of
 * x = 0) sharing a vertex, indexed with 16-bit indices, with texture coordinates and an image in
 * the binary chunk; and a second mesh, not indexed, entirely at x < 0.
 */
function scene(): Glb {
  const positions = new Float32Array([-2, 0, 0, -1, 1, 0, 0, 0, 0, 1, 1, 0, 2, 0, 0]);
  const uvs = new Float32Array([0, 0, 0.1, 0.1, 0.2, 0.2, 0.3, 0.3, 0.4, 0.4]);
  const indices = new Uint16Array([0, 1, 2, 2, 3, 4]);
  const other = new Float32Array([-5, 0, 0, -4, 0, 0, -4, 1, 0]);
  const image = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const parts = [positions, uvs, indices, other, image].map((a) => new Uint8Array(a.buffer));
  const offsets: number[] = [];
  let length = 0;
  for (const part of parts) {
    offsets.push(length);
    length += part.length + ((4 - (part.length % 4)) % 4);
  }
  const bin = new Uint8Array(length);
  parts.forEach((part, i) => bin.set(part, offsets[i]));
  const view = (i: number) => ({ buffer: 0, byteOffset: offsets[i], byteLength: parts[i].length });
  return {
    bin,
    json: {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0 }, { mesh: 1 }],
      meshes: [
        { primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] },
        { primitives: [{ attributes: { POSITION: 3 } }] },
      ],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ bufferView: 4, mimeType: 'image/png' }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 5, type: 'VEC3', min: [-2, 0, 0], max: [2, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 5, type: 'VEC2' },
        { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
        { bufferView: 3, componentType: 5126, count: 3, type: 'VEC3', min: [-5, 0, 0], max: [-4, 1, 0] },
      ],
      bufferViews: [view(0), view(1), view(2), view(3), view(4)],
      buffers: [{ byteLength: length }],
    },
  };
}

/** Reads an accessor's floats back from a GLB. */
function floats(glb: Glb, index: number): number[] {
  const accessors = glb.json.accessors as { bufferView: number; count: number; type: string }[];
  const views = glb.json.bufferViews as { byteOffset: number; byteStride?: number }[];
  const a = accessors[index];
  const width = a.type === 'VEC3' ? 3 : 2;
  const view = views[a.bufferView];
  const stride = view.byteStride ?? width * 4;
  const data = new DataView(glb.bin!.buffer, glb.bin!.byteOffset);
  return Array.from({ length: a.count * width }, (_, k) =>
    data.getFloat32(view.byteOffset + Math.floor(k / width) * stride + (k % width) * 4, true),
  );
}

describe('cropTriangles', () => {
  it('keeps only the triangles inside, with their own vertices and texture coordinates', () => {
    const cropped = cropTriangles(scene(), (x) => x >= 0);
    const meshes = cropped.json.meshes as { primitives: { attributes: Record<string, number>; indices: number }[] }[];
    expect(meshes).toHaveLength(1);
    const primitive = meshes[0].primitives[0];
    expect(floats(cropped, primitive.attributes.POSITION)).toEqual([0, 0, 0, 1, 1, 0, 2, 0, 0]);
    expect(floats(cropped, primitive.attributes.TEXCOORD_0).map((v) => Math.round(v * 10) / 10)).toEqual([
      0.2, 0.2, 0.3, 0.3, 0.4, 0.4,
    ]);
    const accessors = cropped.json.accessors as { count: number; min?: number[]; max?: number[] }[];
    expect(accessors[primitive.indices].count).toBe(3);
    expect(accessors[primitive.attributes.POSITION]).toMatchObject({ min: [0, 0, 0], max: [2, 1, 0] });
  });

  it('drops meshes left empty and the data nothing uses any more', () => {
    const before = scene();
    const cropped = cropTriangles(before, (x) => x >= 0);
    expect(cropped.json.nodes).toEqual([{ mesh: 0 }, {}]);
    expect(cropped.json.accessors).toHaveLength(3);
    expect(cropped.bin!.length).toBeLessThan(before.bin!.length);
  });

  it('keeps the texture image intact', () => {
    const cropped = readGlb(writeGlb(cropTriangles(scene(), (x) => x >= 0)));
    const image = (cropped.json.images as { bufferView: number }[])[0];
    const view = (cropped.json.bufferViews as { byteOffset: number; byteLength: number }[])[image.bufferView];
    expect([...cropped.bin!.subarray(view.byteOffset, view.byteOffset + view.byteLength)]).toEqual([
      137, 80, 78, 71, 1, 2, 3,
    ]);
  });

  it('crops meshes without indices too', () => {
    const cropped = cropTriangles(scene(), (x) => x < -3);
    const meshes = cropped.json.meshes as { primitives: { attributes: Record<string, number> }[] }[];
    expect(meshes).toHaveLength(1);
    expect(floats(cropped, meshes[0].primitives[0].attributes.POSITION)).toEqual([-5, 0, 0, -4, 0, 0, -4, 1, 0]);
    expect(cropped.json.nodes).toEqual([{}, { mesh: 0 }]);
  });

  it('needs a self-contained file', () => {
    expect(() => cropTriangles({ json: { asset: { version: '2.0' } }, bin: null }, () => true)).toThrow();
  });
});

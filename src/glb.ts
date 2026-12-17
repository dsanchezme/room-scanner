/**
 * Minimal GLB (binary glTF 2.0) container editing: read the JSON chunk, change it, write the
 * file back with the binary chunk untouched. Pure: bytes in, bytes out. Enough to place a model
 * in room coordinates and attach its metadata without a 3D library.
 */

const MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

export interface Glb {
  json: GltfJson;
  bin: Uint8Array | null;
}

/** The parts of the glTF JSON this module touches; everything else is kept as is. */
export interface GltfJson {
  asset: { version: string; generator?: string; [key: string]: unknown };
  scene?: number;
  scenes?: { nodes?: number[]; [key: string]: unknown }[];
  nodes?: { children?: number[]; matrix?: number[]; name?: string; [key: string]: unknown }[];
  extras?: Record<string, unknown>;
  [key: string]: unknown;
}

export function readGlb(bytes: Uint8Array): Glb {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== MAGIC) throw new Error('Not a GLB file');
  if (view.getUint32(4, true) !== 2) throw new Error('Only glTF 2.0 GLB files are supported');
  const total = Math.min(view.getUint32(8, true), bytes.length);
  let offset = 12;
  let json: GltfJson | null = null;
  let bin: Uint8Array | null = null;
  while (offset + 8 <= total) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(data)) as GltfJson;
    else if (type === CHUNK_BIN && !bin) bin = data;
    offset += 8 + length;
  }
  if (!json) throw new Error('GLB has no JSON chunk');
  return { json, bin };
}

const pad4 = (n: number) => (4 - (n % 4)) % 4;

export function writeGlb({ json, bin }: Glb): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = pad4(jsonBytes.length);
  const binPad = bin ? pad4(bin.length) : 0;
  const total = 12 + 8 + jsonBytes.length + jsonPad + (bin ? 8 + bin.length + binPad : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length + jsonPad, true);
  view.setUint32(16, CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad); // JSON pads with spaces
  if (bin) {
    const at = 20 + jsonBytes.length + jsonPad;
    view.setUint32(at, bin.length + binPad, true);
    view.setUint32(at + 4, CHUNK_BIN, true);
    out.set(bin, at + 8);
  }
  return out;
}

/**
 * Puts every node of the default scene under one new root node with `matrix` (column-major),
 * so the model shows up in room coordinates, and stores `extras` on the glTF root.
 */
export function placeModel(glb: Glb, matrix: number[], extras: Record<string, unknown>, generator: string): Glb {
  if (matrix.length !== 16 || !matrix.every(Number.isFinite)) throw new Error('Invalid transform matrix');
  const json: GltfJson = structuredClone(glb.json);
  json.nodes ??= [];
  json.scenes ??= [{ nodes: [] }];
  const sceneIndex = json.scene ?? 0;
  const scene = json.scenes[sceneIndex];
  if (!scene) throw new Error('GLB has no default scene');
  const root = json.nodes.length;
  json.nodes.push({ name: 'room', matrix, children: scene.nodes ?? [] });
  scene.nodes = [root];
  json.scene = sceneIndex;
  json.asset = { ...json.asset, generator };
  json.extras = { ...(json.extras ?? {}), ...extras };
  return { json, bin: glb.bin };
}

interface BufferRef {
  uri?: string;
  byteLength: number;
  [key: string]: unknown;
}
interface BufferViewRef {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  [key: string]: unknown;
}
interface ImageRef {
  uri?: string;
  bufferView?: number;
  mimeType?: string;
  name?: string;
  [key: string]: unknown;
}

const MIME_BY_EXTENSION: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

function decodeDataUri(uri: string): { bytes: Uint8Array; mime: string } {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(uri);
  if (!match) throw new Error('Invalid data URI in GLB');
  const [, mime, base64, data] = match;
  if (!base64) return { bytes: new TextEncoder().encode(decodeURIComponent(data)), mime };
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return { bytes, mime };
}

/**
 * Makes a GLB self-contained: buffers and images that point to other files (OpenMVS writes its
 * texture atlases as PNG files next to the GLB) or to data URIs are moved into the one binary
 * chunk, so the model is a single file that can be saved, uploaded and opened anywhere.
 * `read` returns the bytes of a file named by a relative URI. Image names that are local paths
 * are dropped, so no folder of the PC ends up in the shared model.
 */
export function embedResources(glb: Glb, read: (uri: string) => Uint8Array): Glb {
  const json: GltfJson = structuredClone(glb.json);
  const buffers = (json.buffers ?? []) as BufferRef[];
  const views = (json.bufferViews ?? []) as BufferViewRef[];
  const images = (json.images ?? []) as ImageRef[];
  const fetch = (uri: string) => (uri.startsWith('data:') ? decodeDataUri(uri).bytes : read(decodeURIComponent(uri)));
  if (!buffers.some((b) => b.uri) && !images.some((i) => i.uri)) return { json, bin: glb.bin };

  const parts: Uint8Array[] = [];
  let length = 0;
  const append = (bytes: Uint8Array) => {
    const offset = length;
    parts.push(bytes);
    length += bytes.length;
    const pad = pad4(length);
    if (pad) {
      parts.push(new Uint8Array(pad));
      length += pad;
    }
    return offset;
  };

  // Every buffer goes into the binary chunk, in order; the GLB's own chunk is buffer 0's data.
  const bufferOffsets = buffers.map((buffer, index) => {
    if (buffer.uri) return append(fetch(buffer.uri));
    if (index === 0 && glb.bin) return append(glb.bin.subarray(0, buffer.byteLength));
    throw new Error(`GLB buffer ${index} has no data`);
  });
  for (const view of views) {
    view.byteOffset = (view.byteOffset ?? 0) + bufferOffsets[view.buffer];
    view.buffer = 0;
  }
  for (const image of images) {
    if (image.uri) {
      const uri = image.uri;
      const mime = uri.startsWith('data:')
        ? decodeDataUri(uri).mime
        : MIME_BY_EXTENSION[uri.split('.').pop()?.toLowerCase() ?? ''];
      const bytes = fetch(uri);
      views.push({ buffer: 0, byteOffset: append(bytes), byteLength: bytes.length });
      image.bufferView = views.length - 1;
      image.mimeType = image.mimeType ?? mime ?? 'image/png';
      delete image.uri;
    }
    if (image.name && /[\\/]/.test(image.name)) delete image.name;
  }
  const bin = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bin.set(part, at);
    at += part.length;
  }
  json.buffers = [{ byteLength: length }];
  json.bufferViews = views;
  json.images = images;
  return { json, bin };
}

interface AccessorRef {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  sparse?: unknown;
  [key: string]: unknown;
}
interface PrimitiveRef {
  attributes: Record<string, number>;
  indices?: number;
  mode?: number;
  targets?: Record<string, number>[];
  [key: string]: unknown;
}
interface MeshRef {
  primitives: PrimitiveRef[];
  [key: string]: unknown;
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const TRIANGLES = 4;
const ELEMENT_ARRAY_BUFFER = 34963;

/**
 * Keeps only the triangles whose three corners pass `keep` (positions in the mesh's own
 * coordinates), drops the vertices no triangle uses any more and rewrites the binary chunk without
 * the old data, so the file shrinks with the mesh. Used to cut a scanned object out of everything
 * else the photos saw (the floor, walls, other furniture). Textures are kept as they are.
 *
 * Handles indexed or plain triangle lists with float positions, any vertex attributes, and one
 * embedded buffer (run `embedResources` first). Primitives it cannot read (other modes, sparse
 * or morph-target data) are left untouched; meshes left with no triangles are removed.
 */
export function cropTriangles(glb: Glb, keep: (x: number, y: number, z: number) => boolean): Glb {
  const json: GltfJson = structuredClone(glb.json);
  const bin = glb.bin;
  const buffers = (json.buffers ?? []) as BufferRef[];
  if (!bin || buffers.length !== 1 || buffers[0].uri) throw new Error('cropTriangles needs a self-contained GLB');
  const accessors = (json.accessors ?? []) as AccessorRef[];
  const views = (json.bufferViews ?? []) as (BufferViewRef & { byteStride?: number; target?: number })[];
  const meshes = (json.meshes ?? []) as MeshRef[];
  const added: { bytes: Uint8Array; byteStride?: number; target?: number }[] = [];

  /** Byte location of element `i` of an accessor. */
  const locate = (accessor: AccessorRef) => {
    const view = views[accessor.bufferView!];
    const size = COMPONENTS[accessor.type] * COMPONENT_BYTES[accessor.componentType];
    const stride = view.byteStride ?? size;
    const start = bin.byteOffset + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return { size, at: (i: number) => start + i * stride };
  };
  const data = new DataView(bin.buffer);
  const readIndex = (accessor: AccessorRef, i: number, at: (i: number) => number) => {
    if (accessor.componentType === UNSIGNED_INT) return data.getUint32(at(i), true);
    if (accessor.componentType === UNSIGNED_SHORT) return data.getUint16(at(i), true);
    return data.getUint8(at(i));
  };
  const addAccessor = (accessor: AccessorRef) => accessors.push(accessor) - 1;
  const addView = (bytes: Uint8Array, byteStride?: number, target?: number) => {
    added.push({ bytes, byteStride, target });
    return views.length + added.length - 1;
  };

  const readable = (p: PrimitiveRef) =>
    (p.mode ?? TRIANGLES) === TRIANGLES &&
    !p.targets?.length &&
    p.attributes.POSITION !== undefined &&
    accessors[p.attributes.POSITION].componentType === FLOAT &&
    accessors[p.attributes.POSITION].type === 'VEC3' &&
    [p.indices, ...Object.values(p.attributes)].every(
      (i) => i === undefined || (accessors[i].bufferView !== undefined && !accessors[i].sparse),
    );

  for (const mesh of meshes) {
    mesh.primitives = mesh.primitives.flatMap((primitive): PrimitiveRef[] => {
      if (!readable(primitive)) return [primitive];
      const positions = accessors[primitive.attributes.POSITION];
      const pos = locate(positions);
      const inside = new Uint8Array(positions.count);
      for (let v = 0; v < positions.count; v++) {
        const at = pos.at(v);
        inside[v] = keep(data.getFloat32(at, true), data.getFloat32(at + 4, true), data.getFloat32(at + 8, true))
          ? 1
          : 0;
      }
      const indexAccessor = primitive.indices === undefined ? null : accessors[primitive.indices];
      const indexAt = indexAccessor ? locate(indexAccessor).at : null;
      const corner = (i: number) => (indexAccessor ? readIndex(indexAccessor, i, indexAt!) : i);
      const corners = indexAccessor ? indexAccessor.count : positions.count;

      const remap = new Int32Array(positions.count).fill(-1);
      const order: number[] = [];
      const triangles: number[] = [];
      for (let i = 0; i + 2 < corners; i += 3) {
        const tri = [corner(i), corner(i + 1), corner(i + 2)];
        if (!tri.every((v) => v < positions.count && inside[v])) continue;
        for (const v of tri) {
          if (remap[v] < 0) remap[v] = order.push(v) - 1;
          triangles.push(remap[v]);
        }
      }
      if (!triangles.length) return [];

      const attributes: Record<string, number> = {};
      for (const [name, index] of Object.entries(primitive.attributes)) {
        const source = accessors[index];
        const { size, at } = locate(source);
        const stride = Math.ceil(size / 4) * 4; // vertex attributes are 4-byte aligned
        const bytes = new Uint8Array(order.length * stride);
        order.forEach((v, k) => bytes.set(new Uint8Array(bin.buffer, at(v), size), k * stride));
        const copy: AccessorRef = { ...source, bufferView: addView(bytes, stride !== size ? stride : undefined) };
        delete copy.byteOffset;
        delete copy.min;
        delete copy.max;
        copy.count = order.length;
        if (name === 'POSITION') Object.assign(copy, bounds(bytes, order.length, stride));
        attributes[name] = addAccessor(copy);
      }
      const wide = order.length > 0xffff;
      const indexBytes = new Uint8Array(triangles.length * (wide ? 4 : 2));
      const out = new DataView(indexBytes.buffer);
      triangles.forEach((v, k) => (wide ? out.setUint32(k * 4, v, true) : out.setUint16(k * 2, v, true)));
      const indices = addAccessor({
        bufferView: addView(indexBytes, undefined, ELEMENT_ARRAY_BUFFER),
        componentType: wide ? UNSIGNED_INT : UNSIGNED_SHORT,
        count: triangles.length,
        type: 'SCALAR',
      });
      return [{ ...primitive, attributes, indices }];
    });
  }

  // Meshes with nothing left go, and the nodes that drew them stop pointing at them.
  const meshIndex = new Map<number, number>();
  json.meshes = meshes.filter((mesh, i) => {
    if (!mesh.primitives.length) return false;
    meshIndex.set(i, meshIndex.size);
    return true;
  });
  for (const node of json.nodes ?? []) {
    if (typeof node.mesh !== 'number') continue;
    if (meshIndex.has(node.mesh)) node.mesh = meshIndex.get(node.mesh);
    else delete node.mesh;
  }
  return repack({ json, bin }, accessors, views, added);
}

/** Bounds of float VEC3 data, as glTF requires on POSITION accessors. */
function bounds(bytes: Uint8Array, count: number, stride: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < count; v++) {
    for (let c = 0; c < 3; c++) {
      const value = view.getFloat32(v * stride + c * 4, true);
      min[c] = Math.min(min[c], value);
      max[c] = Math.max(max[c], value);
    }
  }
  return { min, max };
}

/**
 * Rewrites the binary chunk with only the data still used: accessors no mesh, skin or animation
 * refers to are dropped, then buffer views no accessor or image refers to. Indices are renumbered.
 */
function repack(
  glb: Glb,
  accessors: AccessorRef[],
  views: (BufferViewRef & { byteStride?: number; target?: number })[],
  added: { bytes: Uint8Array; byteStride?: number; target?: number }[],
): Glb {
  const json = glb.json;
  const usedAccessors = new Set<number>();
  for (const mesh of (json.meshes ?? []) as MeshRef[]) {
    for (const p of mesh.primitives) {
      Object.values(p.attributes).forEach((i) => usedAccessors.add(i));
      if (p.indices !== undefined) usedAccessors.add(p.indices);
      p.targets?.forEach((target) => Object.values(target).forEach((i) => usedAccessors.add(i)));
    }
  }
  for (const skin of (json.skins ?? []) as { inverseBindMatrices?: number }[]) {
    if (skin.inverseBindMatrices !== undefined) usedAccessors.add(skin.inverseBindMatrices);
  }
  for (const animation of (json.animations ?? []) as { samplers?: { input: number; output: number }[] }[]) {
    animation.samplers?.forEach((s) => usedAccessors.add(s.input).add(s.output));
  }
  const accessorIndex = new Map<number, number>();
  const keptAccessors = accessors.filter((_, i) => {
    if (!usedAccessors.has(i)) return false;
    accessorIndex.set(i, accessorIndex.size);
    return true;
  });
  const renumber = (i: number) => accessorIndex.get(i)!;
  for (const mesh of (json.meshes ?? []) as MeshRef[]) {
    for (const p of mesh.primitives) {
      for (const name of Object.keys(p.attributes)) p.attributes[name] = renumber(p.attributes[name]);
      if (p.indices !== undefined) p.indices = renumber(p.indices);
      p.targets?.forEach((target) => Object.keys(target).forEach((name) => (target[name] = renumber(target[name]))));
    }
  }
  for (const skin of (json.skins ?? []) as { inverseBindMatrices?: number }[]) {
    if (skin.inverseBindMatrices !== undefined) skin.inverseBindMatrices = renumber(skin.inverseBindMatrices);
  }
  for (const animation of (json.animations ?? []) as { samplers?: { input: number; output: number }[] }[]) {
    animation.samplers?.forEach((s) => Object.assign(s, { input: renumber(s.input), output: renumber(s.output) }));
  }

  const images = (json.images ?? []) as ImageRef[];
  const allViews = [
    ...views.map((view) => ({
      ...view,
      bytes: glb.bin!.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength),
    })),
    ...added.map(({ bytes, byteStride, target }) => ({
      buffer: 0,
      byteLength: bytes.length,
      byteStride,
      target,
      bytes,
    })),
  ];
  const usedViews = new Set<number>();
  keptAccessors.forEach((a) => a.bufferView !== undefined && usedViews.add(a.bufferView));
  images.forEach((image) => image.bufferView !== undefined && usedViews.add(image.bufferView));

  const parts: Uint8Array[] = [];
  let length = 0;
  const viewIndex = new Map<number, number>();
  const newViews: BufferViewRef[] = [];
  allViews.forEach((view, i) => {
    if (!usedViews.has(i)) return;
    const { bytes, byteStride, target, ...rest } = view;
    viewIndex.set(i, newViews.length);
    newViews.push({
      ...rest,
      buffer: 0,
      byteOffset: length,
      byteLength: bytes.length,
      ...(byteStride !== undefined ? { byteStride } : {}),
      ...(target !== undefined ? { target } : {}),
    });
    parts.push(bytes);
    length += bytes.length;
    const pad = pad4(length);
    if (pad) {
      parts.push(new Uint8Array(pad));
      length += pad;
    }
  });
  for (const accessor of keptAccessors) {
    if (accessor.bufferView !== undefined) accessor.bufferView = viewIndex.get(accessor.bufferView);
  }
  for (const image of images) {
    if (image.bufferView !== undefined) image.bufferView = viewIndex.get(image.bufferView);
  }
  const bin = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bin.set(part, at);
    at += part.length;
  }
  json.accessors = keptAccessors;
  json.bufferViews = newViews;
  json.buffers = [{ byteLength: length }];
  return { json, bin };
}

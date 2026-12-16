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

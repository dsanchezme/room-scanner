/**
 * Reads the vertex positions of a PLY point cloud (OpenMVS writes binary little-endian; ASCII is
 * accepted too). Only x, y, z are kept. Pure: works on bytes.
 */

const TYPE_SIZES: Record<string, number> = {
  char: 1,
  int8: 1,
  uchar: 1,
  uint8: 1,
  short: 2,
  int16: 2,
  ushort: 2,
  uint16: 2,
  int: 4,
  int32: 4,
  uint: 4,
  uint32: 4,
  float: 4,
  float32: 4,
  double: 8,
  float64: 8,
};

interface Element {
  name: string;
  count: number;
  props: { name: string; type: string; listCount?: string }[];
}

export interface PointCloud {
  /** x, y, z interleaved. */
  positions: Float32Array;
  /** Vertices in the file before subsampling. */
  total: number;
}

function readScalar(view: DataView, offset: number, type: string, little: boolean): number {
  switch (type) {
    case 'char':
    case 'int8':
      return view.getInt8(offset);
    case 'uchar':
    case 'uint8':
      return view.getUint8(offset);
    case 'short':
    case 'int16':
      return view.getInt16(offset, little);
    case 'ushort':
    case 'uint16':
      return view.getUint16(offset, little);
    case 'int':
    case 'int32':
      return view.getInt32(offset, little);
    case 'uint':
    case 'uint32':
      return view.getUint32(offset, little);
    case 'float':
    case 'float32':
      return view.getFloat32(offset, little);
    case 'double':
    case 'float64':
      return view.getFloat64(offset, little);
  }
  throw new Error(`Unsupported PLY type: ${type}`);
}

/**
 * Parses a PLY file. Keeps at most `maxPoints` vertices, evenly spread over the file, which is
 * plenty for measuring a room and keeps memory bounded on clouds of tens of millions of points.
 */
export function parsePly(bytes: Uint8Array, maxPoints = 400_000): PointCloud {
  const headerEnd = findHeaderEnd(bytes);
  const header = new TextDecoder().decode(bytes.subarray(0, headerEnd)).split(/\r?\n/);
  if (header[0].trim() !== 'ply') throw new Error('Not a PLY file');
  let format = '';
  const elements: Element[] = [];
  for (const raw of header.slice(1)) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0] === 'format') format = parts[1];
    else if (parts[0] === 'element') elements.push({ name: parts[1], count: Number(parts[2]), props: [] });
    else if (parts[0] === 'property') {
      const element = elements.at(-1);
      if (!element) throw new Error('PLY property before any element');
      if (parts[1] === 'list') element.props.push({ name: parts[4], type: parts[3], listCount: parts[2] });
      else element.props.push({ name: parts[2], type: parts[1] });
    }
  }
  const vertex = elements.find((e) => e.name === 'vertex');
  if (!vertex) throw new Error('PLY has no vertex element');
  const axes = ['x', 'y', 'z'].map((n) => vertex.props.findIndex((p) => p.name === n));
  if (axes.some((i) => i < 0)) throw new Error('PLY vertices have no x, y, z');
  if (elements[0] !== vertex) throw new Error('PLY vertex element must come first');

  const step = Math.max(1, Math.ceil(vertex.count / maxPoints));
  const kept = Math.ceil(vertex.count / step);
  const positions = new Float32Array(kept * 3);
  const body = headerEnd + 1;

  if (format === 'ascii') {
    const lines = new TextDecoder().decode(bytes.subarray(body)).split(/\r?\n/);
    for (let i = 0, k = 0; i < vertex.count && k < kept; i += step, k++) {
      const values = lines[i].trim().split(/\s+/).map(Number);
      for (let a = 0; a < 3; a++) positions[k * 3 + a] = values[axes[a]];
    }
    return { positions, total: vertex.count };
  }
  if (format !== 'binary_little_endian' && format !== 'binary_big_endian') {
    throw new Error(`Unsupported PLY format: ${format}`);
  }
  const little = format === 'binary_little_endian';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sizeOf = (type: string) => {
    const size = TYPE_SIZES[type];
    if (!size) throw new Error(`Unsupported PLY type: ${type}`);
    return size;
  };
  const props = vertex.props.map((p) => ({
    ...p,
    size: sizeOf(p.type),
    countSize: p.listCount ? sizeOf(p.listCount) : 0,
    axis: axes.indexOf(vertex.props.indexOf(p)),
  }));
  // OpenMVS stores per-point lists (the photos that see it), so vertices vary in size and are
  // walked one by one; fixed-size vertices could be indexed, but one path is simpler and fast enough.
  let offset = body;
  for (let i = 0, k = 0; i < vertex.count; i++) {
    const keep = i % step === 0 && k < kept;
    for (const p of props) {
      if (p.countSize) {
        if (offset + p.countSize > bytes.length) throw new Error('PLY file is truncated');
        offset += p.countSize + readScalar(view, offset, p.listCount!, little) * p.size;
        continue;
      }
      if (offset + p.size > bytes.length) throw new Error('PLY file is truncated');
      if (keep && p.axis >= 0) positions[k * 3 + p.axis] = readScalar(view, offset, p.type, little);
      offset += p.size;
    }
    if (keep) k++;
  }
  if (offset > bytes.length) throw new Error('PLY file is truncated');
  return { positions, total: vertex.count };
}

/** Index of the newline that ends `end_header`. */
function findHeaderEnd(bytes: Uint8Array): number {
  const marker = new TextEncoder().encode('end_header');
  const limit = Math.min(bytes.length, 64 * 1024);
  outer: for (let i = 0; i + marker.length <= limit; i++) {
    for (let j = 0; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
    let end = i + marker.length;
    while (end < bytes.length && bytes[end] !== 0x0a) end++;
    return end;
  }
  throw new Error('PLY header has no end_header');
}

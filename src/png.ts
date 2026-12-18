import { unzlibSync, zlibSync } from 'fflate';
import type { Mask } from './hull';

/**
 * The object masks kept with each photo, as small PNG files: black background, white object.
 * PNG so anyone can open them from the exported archive and see what the app picked. Pure, and
 * shared by the app and the PC engine, so both read exactly what the other writes.
 *
 * Writes 8-bit greyscale without filters (a mask compresses well as it is). Reads any 8-bit,
 * non-interlaced greyscale, grey + alpha, RGB or RGBA PNG, so a mask edited by hand still loads.
 */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A mask as a greyscale PNG: 255 where the object is, 0 elsewhere. */
export function encodeMaskPng(mask: Mask): Uint8Array<ArrayBuffer> {
  const { width, height, data } = mask;
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit, greyscale, deflate, no filter, not interlaced
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw[y * (width + 1) + 1 + x] = data[y * width + x] ? 255 : 0;
  }
  return assemble(header, raw);
}

function assemble(header: Uint8Array, raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const parts = [
    Uint8Array.from(SIGNATURE),
    chunk('IHDR', header),
    chunk('IDAT', zlibSync(raw)),
    chunk('IEND', new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * A color picture (RGBA pixels, alpha ignored) as an 8-bit RGB PNG, for the textures of models
 * made on the phone. Every row uses the Paeth filter, which suits photos.
 */
export function encodeRgbPng(width: number, height: number, rgba: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  if (rgba.length < width * height * 4) throw new PngError('Too few pixels for the size');
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit, RGB, deflate, standard filters, not interlaced
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  const at = (x: number, y: number, c: number) => (x < 0 || y < 0 ? 0 : rgba[(y * width + x) * 4 + c]);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 4; // Paeth
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        const a = at(x - 1, y, c);
        const b = at(x, y - 1, c);
        const d = at(x - 1, y - 1, c);
        const p = a + b - d;
        const [pa, pb, pd] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - d)];
        const predictor = pa <= pb && pa <= pd ? a : pb <= pd ? b : d;
        raw[row + 1 + x * 3 + c] = (at(x, y, c) - predictor) & 0xff;
      }
    }
  }
  return assemble(header, raw);
}

export class PngError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PngError';
  }
}

/** Largest mask side accepted: masks are a few hundred pixels; this stops absurd sizes. */
const MAX_SIDE = 8192;

/** A PNG as a mask: a pixel is the object where its brightness (and alpha) is at least half. */
export function decodeMaskPng(bytes: Uint8Array): Mask {
  if (bytes.length < 8 || SIGNATURE.some((b, i) => bytes[i] !== b)) throw new PngError('Not a PNG file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (data.length !== length) throw new PngError('Truncated PNG');
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const [depth, color, , , interlace] = data.subarray(8, 13);
      if (depth !== 8 || interlace !== 0 || ![0, 2, 4, 6].includes(color)) {
        throw new PngError('Only 8-bit, non-interlaced greyscale or RGB(A) PNGs are supported');
      }
      colorType = color;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + length;
  }
  if (colorType < 0 || !width || !height || width > MAX_SIDE || height > MAX_SIDE) {
    throw new PngError('Invalid PNG header');
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType as 0 | 2 | 4 | 6];
  const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  idat.reduce((at, d) => (joined.set(d, at), at + d.length), 0);
  let raw: Uint8Array;
  try {
    raw = unzlibSync(joined);
  } catch {
    throw new PngError('Corrupt PNG data');
  }
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new PngError('Truncated PNG data');

  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[i - channels] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= channels ? prev[i - channels] : 0;
      let predictor: number;
      switch (filter) {
        case 0:
          predictor = 0;
          break;
        case 1:
          predictor = a;
          break;
        case 2:
          predictor = b;
          break;
        case 3:
          predictor = (a + b) >> 1;
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default:
          throw new PngError(`Unknown PNG filter ${filter}`);
      }
      out[i] = (line[i] + predictor) & 0xff;
    }
  }

  const data = new Uint8Array(width * height);
  for (let p = 0; p < width * height; p++) {
    const px = pixels.subarray(p * channels, (p + 1) * channels);
    const grey = channels >= 3 ? (px[0] + px[1] + px[2]) / 3 : px[0];
    const alpha = channels === 2 ? px[1] : channels === 4 ? px[3] : 255;
    data[p] = grey >= 128 && alpha >= 128 ? 1 : 0;
  }
  return { width, height, data };
}

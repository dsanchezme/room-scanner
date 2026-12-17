import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { Mask } from '../src/hull';
import { decodeMaskPng, encodeMaskPng, PngError } from '../src/png';

const mask: Mask = { width: 5, height: 3, data: Uint8Array.from([0, 1, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1, 0, 0]) };

/** A PNG built by hand, with a chosen filter on every row, as other tools write them. */
function handMade(width: number, height: number, colorType: number, rows: number[][], filter: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(
      [...type].map((c) => c.charCodeAt(0)),
      4,
    );
    out.set(data, 8);
    v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, colorType, 0, 0, 0], 8);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType]!;
  // Encode with the filter (Sub = 1 or Up = 2), so decoding must undo it.
  const raw: number[] = [];
  rows.forEach((row, y) => {
    raw.push(filter);
    row.forEach((v, i) => {
      const predictor =
        filter === 1 ? (i >= channels ? row[i - channels] : 0) : filter === 2 && y > 0 ? rows[y - 1][i] : 0;
      raw.push((v - predictor) & 0xff);
    });
  });
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibSync(Uint8Array.from(raw))),
    chunk('IEND', new Uint8Array()),
  ];
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

describe('mask PNGs', () => {
  it('reads back what it writes', () => {
    expect(decodeMaskPng(encodeMaskPng(mask))).toEqual(mask);
  });

  it('reads filtered RGBA rows, where transparent pixels are background', () => {
    const white = [255, 255, 255, 255];
    const clear = [255, 255, 255, 0];
    const black = [0, 0, 0, 255];
    const png = handMade(
      3,
      2,
      6,
      [
        [...white, ...clear, ...black],
        [...black, ...white, ...white],
      ],
      1,
    );
    expect(Array.from(decodeMaskPng(png).data)).toEqual([1, 0, 0, 0, 1, 1]);
    const up = handMade(
      2,
      2,
      0,
      [
        [0, 255],
        [255, 255],
      ],
      2,
    );
    expect(Array.from(decodeMaskPng(up).data)).toEqual([0, 1, 1, 1]);
  });

  it('refuses what is not a PNG it can read', () => {
    expect(() => decodeMaskPng(new Uint8Array([1, 2, 3]))).toThrow(PngError);
    const png = encodeMaskPng(mask);
    expect(() => decodeMaskPng(png.subarray(0, 40))).toThrow(PngError);
  });
});

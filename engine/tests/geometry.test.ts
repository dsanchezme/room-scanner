// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseImagesTxt } from '../src/colmap';
import {
  median,
  mulMat,
  mulMatVec,
  quantileSorted,
  quatToMat,
  rotationBetween,
  symmetricEigen,
  transpose,
  type Vec3,
} from '../src/math';
import { parsePly } from '../src/ply';

const close = (a: readonly number[], b: readonly number[], digits = 6) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

describe('math', () => {
  it('turns a quaternion into an orthonormal rotation', () => {
    const r = quatToMat(0.8, 0.3, -0.4, 0.33);
    const identity = mulMat(r, transpose(r));
    close(identity.flat(), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it('rotates one direction onto another, also when they are opposite', () => {
    for (const from of [
      [0.6, 0.8, 0],
      [0, -1, 0],
      [0, 1, 0],
    ] as Vec3[]) {
      close(mulMatVec(rotationBetween(from, [0, 1, 0]), from), [0, 1, 0]);
    }
  });

  it('finds eigenvalues of a symmetric matrix in ascending order', () => {
    const { values, vectors } = symmetricEigen([
      [2, 1, 0],
      [1, 2, 0],
      [0, 0, 5],
    ]);
    close(values, [1, 3, 5]);
    expect(Math.abs(vectors[0][0] + vectors[0][1])).toBeLessThan(1e-9);
  });

  it('interpolates quantiles and medians', () => {
    expect(quantileSorted([0, 10], 0.25)).toBe(2.5);
    expect(median([3, 1, 2])).toBe(2);
    expect(quantileSorted([], 0.5)).toBeNaN();
  });
});

describe('COLMAP images.txt', () => {
  const text = [
    '# Image list with two lines of data per image:',
    '#   IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME',
    '# Number of images: 2',
    '1 1 0 0 0 -1 -2 -3 1 001.jpg',
    '10.0 20.0 -1',
    '2 0.7071068 0 0.7071068 0 0 0 5 1 my photo.jpg',
    '',
    '',
  ].join('\n');

  it('reads poses, camera centers and axes', () => {
    const [a, b] = parseImagesTxt(text);
    expect(a.name).toBe('001.jpg');
    close(a.center, [1, 2, 3]);
    close(a.forward, [0, 0, 1]);
    expect(b.name).toBe('my photo.jpg');
    // 90° about Y: the camera looks along world −X... its center is −Rᵀt.
    close(b.center, [5, 0, 0], 5);
  });

  it('accepts images without 2D points and rejects broken lines', () => {
    expect(parseImagesTxt('1 1 0 0 0 0 0 0 1 a.jpg\n\n')).toHaveLength(1);
    expect(() => parseImagesTxt('1 x 0 0 0 0 0 0 1 a.jpg\n\n')).toThrow();
  });
});

describe('PLY', () => {
  const header = (format: string, count: number, props: string) =>
    `ply\nformat ${format} 1.0\nelement vertex ${count}\n${props}end_header\n`;

  it('reads binary little-endian vertices with extra properties', () => {
    const head = new TextEncoder().encode(
      header('binary_little_endian', 2, 'property float x\nproperty float y\nproperty float z\nproperty uchar red\n'),
    );
    const body = new DataView(new ArrayBuffer(2 * 13));
    [1, 2, 3, 4, 5, 6].forEach((v, i) => body.setFloat32(Math.floor(i / 3) * 13 + (i % 3) * 4, v, true));
    const bytes = new Uint8Array(head.length + 26);
    bytes.set(head);
    bytes.set(new Uint8Array(body.buffer), head.length);
    const cloud = parsePly(bytes);
    expect([...cloud.positions]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(cloud.total).toBe(2);
  });

  it('reads ASCII and subsamples large clouds evenly', () => {
    const lines = Array.from({ length: 10 }, (_, i) => `${i} 0 0`).join('\n');
    const bytes = new TextEncoder().encode(
      header('ascii', 10, 'property float x\nproperty float y\nproperty float z\n') + lines,
    );
    const cloud = parsePly(bytes, 5);
    expect([...cloud.positions].filter((_, i) => i % 3 === 0)).toEqual([0, 2, 4, 6, 8]);
  });

  it('rejects files that are not point clouds or are cut short', () => {
    expect(() => parsePly(new TextEncoder().encode('hello'))).toThrow();
    const short = new TextEncoder().encode(
      header('binary_little_endian', 5, 'property float x\nproperty float y\nproperty float z\n'),
    );
    expect(() => parsePly(short)).toThrow(/truncated/);
  });
});

describe('PLY from OpenMVS', () => {
  it('skips the per-point view lists', () => {
    const head = new TextEncoder().encode(
      'ply\nformat binary_little_endian 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\n' +
        'property list uint8 uint32 view_indices\nend_header\n',
    );
    // Vertex 1: (1,2,3) seen by 2 photos; vertex 2: (4,5,6) seen by none.
    const body = new DataView(new ArrayBuffer(12 + 1 + 8 + 12 + 1));
    [1, 2, 3].forEach((v, i) => body.setFloat32(i * 4, v, true));
    body.setUint8(12, 2);
    [4, 5, 6].forEach((v, i) => body.setFloat32(21 + i * 4, v, true));
    body.setUint8(33, 0);
    const bytes = new Uint8Array(head.length + body.byteLength);
    bytes.set(head);
    bytes.set(new Uint8Array(body.buffer), head.length);
    expect([...parsePly(bytes).positions]).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

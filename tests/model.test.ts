import { describe, expect, it } from 'vitest';
import { boxName, footprint, newBox, placeBox, replaceBox, rotateBox, sizeCm } from '../src/furniture';
import { embedResources, placeModel, readGlb, writeGlb } from '../src/glb';
import { EXTRAS_KEY, foreignResult, parseModelResult, resultFromGlbJson, type ModelBox } from '../src/model-format';

const OUTLINE: [number, number][] = [
  [-2, -1.5],
  [2, -1.5],
  [2, 1.5],
  [-2, 1.5],
];
const box = (over: Partial<ModelBox> = {}): ModelBox => ({
  id: 'b1',
  label: '',
  x: 0,
  z: 0,
  sx: 1,
  sy: 0.8,
  sz: 0.5,
  yawDeg: 0,
  status: 'ESTIMATED',
  source: 'detected',
  ...over,
});

describe('model result', () => {
  it('reads a valid result and repairs what is missing, never inventing values', () => {
    const result = parseModelResult({
      app: 'room-scanner',
      roomId: 'r1',
      scale: { status: 'ESTIMATED', factor: 0.5, sources: ['length', 3], spread: 0.02 },
      dimensions: { length: { valueCm: 400, status: 'MEASURED' }, width: { valueCm: 'x', status: 'ESTIMATED' } },
      objects: [{ x: 1, z: 2, sx: -1, sy: 1, sz: 1 }, { x: 'bad' }],
      warnings: ['noObjects', 'madeUp'],
    })!;
    expect(result.dimensions.length).toEqual({ valueCm: 400, status: 'MEASURED' });
    expect(result.dimensions.width).toEqual({ valueCm: null, status: 'PENDING' });
    expect(result.dimensions.height.status).toBe('PENDING');
    expect(result.scale.sources).toEqual(['length']);
    expect(result.objects).toHaveLength(1);
    expect(result.objects[0]).toMatchObject({ id: 'box-1', sx: 1, status: 'ESTIMATED' });
    expect(result.warnings).toEqual(['noObjects']);
  });

  it('drops a scale status without a factor', () => {
    expect(parseModelResult({ app: 'room-scanner', roomId: 'r', scale: { status: 'ESTIMATED' } })!.scale.status).toBe(
      'PENDING',
    );
  });

  it('treats a GLB from another app as unscaled', () => {
    expect(parseModelResult({ app: 'other', roomId: 'x' })).toBeNull();
    const result = resultFromGlbJson({}, 'file-1', 'sofa');
    expect(result).toMatchObject({ roomId: 'file-1', roomName: 'sofa', warnings: ['noScale'] });
    expect(foreignResult('a', 'b').dimensions.length.status).toBe('PENDING');
  });
});

describe('GLB', () => {
  const sample = () =>
    writeGlb({
      json: { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ name: 'mesh' }] },
      bin: new Uint8Array([1, 2, 3, 4, 5]),
    });

  it('round-trips JSON and binary chunks with 4-byte alignment', () => {
    const bytes = sample();
    expect(bytes.length % 4).toBe(0);
    const glb = readGlb(bytes);
    expect(glb.json.nodes![0].name).toBe('mesh');
    expect([...glb.bin!.subarray(0, 5)]).toEqual([1, 2, 3, 4, 5]);
  });

  it('wraps the scene in a placed root node and stores the result', () => {
    const matrix = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 2, 3, 1];
    const placed = readGlb(writeGlb(placeModel(readGlb(sample()), matrix, { [EXTRAS_KEY]: { a: 1 } }, 'test')));
    expect(placed.json.scenes![0].nodes).toEqual([1]);
    expect(placed.json.nodes![1]).toEqual({ name: 'room', matrix, children: [0] });
    expect(placed.json.extras).toEqual({ [EXTRAS_KEY]: { a: 1 } });
    expect(placed.json.asset.generator).toBe('test');
  });

  it('moves textures and extra buffers into the binary chunk, as OpenMVS leaves them outside', () => {
    const glb = {
      json: {
        asset: { version: '2.0' },
        buffers: [{ byteLength: 5 }, { byteLength: 3, uri: 'data:application/octet-stream;base64,BwgJ' }],
        bufferViews: [
          { buffer: 0, byteLength: 5 },
          { buffer: 1, byteOffset: 1, byteLength: 2 },
        ],
        images: [{ uri: 'scene_textured_0.png', name: '/tmp/jobs/1/dense/scene_textured_0' }],
      },
      bin: new Uint8Array([1, 2, 3, 4, 5]),
    };
    const files: Record<string, Uint8Array> = { 'scene_textured_0.png': new Uint8Array([137, 80, 78]) };
    const out = readGlb(writeGlb(embedResources(glb, (uri) => files[uri])));
    expect(out.json.buffers).toEqual([{ byteLength: out.bin!.length }]);
    const [, extra, image] = out.json.bufferViews as { buffer: number; byteOffset: number; byteLength: number }[];
    expect(extra).toEqual({ buffer: 0, byteOffset: 9, byteLength: 2 });
    expect([...out.bin!.subarray(extra.byteOffset, extra.byteOffset + 2)]).toEqual([8, 9]);
    expect([...out.bin!.subarray(image.byteOffset, image.byteOffset + 3)]).toEqual([137, 80, 78]);
    expect(out.json.images).toEqual([{ bufferView: 2, mimeType: 'image/png' }]);
  });

  it('leaves a self-contained GLB as it is', () => {
    const glb = readGlb(sample());
    expect(embedResources(glb, () => new Uint8Array()).bin).toBe(glb.bin);
  });

  it('rejects files that are not GLB and invalid matrices', () => {
    expect(() => readGlb(new Uint8Array(40))).toThrow(/Not a GLB/);
    expect(() => placeModel(readGlb(sample()), [1, 2], {}, 'x')).toThrow();
  });
});

describe('furniture', () => {
  it('keeps boxes inside the room when dragged against a wall', () => {
    expect(placeBox(box(), 10, -10, OUTLINE)).toMatchObject({ x: 1.5, z: -1.25 });
    expect(placeBox(box(), 10, -10, [])).toMatchObject({ x: 10, z: -10 });
  });

  it('turns a box a quarter turn and swaps its footprint', () => {
    const turned = rotateBox(box({ x: 1.5 }), OUTLINE);
    expect(turned.yawDeg).toBe(90);
    const { hx, hz } = footprint(turned);
    expect(hx).toBeCloseTo(0.25);
    expect(hz).toBeCloseTo(0.5);
    expect(turned.x).toBe(1.5);
    expect(rotateBox(box({ yawDeg: 270 }), OUTLINE).yawDeg).toBe(0);
  });

  it('adds user boxes with unique ids, ESTIMATED until measured', () => {
    const first = newBox([], OUTLINE);
    const second = newBox([first], OUTLINE);
    expect(first).toMatchObject({ id: 'user-1', source: 'user', status: 'ESTIMATED' });
    expect(second.id).toBe('user-2');
  });

  it('names and sizes boxes for the list', () => {
    expect(boxName(box(), 2, (n) => `Objeto ${n}`)).toBe('Objeto 3');
    expect(boxName(box({ label: ' Cama ' }), 0, () => '')).toBe('Cama');
    expect(sizeCm(box())).toEqual({ x: 100, y: 80, z: 50 });
    expect(replaceBox([box(), box({ id: 'b2' })], box({ id: 'b2', x: 1 }))[1].x).toBe(1);
  });
});

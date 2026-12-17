import { describe, expect, it } from 'vitest';
import { readGlb } from '../src/glb';
import { meshGlb } from '../src/glb-mesh';
import { parseModelResult } from '../src/model-format';
import { buildObjectModel, placeObject, PhoneProcessError, toObjectFrame, type PhoneShot } from '../src/phone-object';
import { renderOrbit } from './synthetic-object';

const capture = (measures: { key: string; valueCm: number | null }[], photos = 48) => ({
  roomId: 'object-1',
  roomName: 'Sample table',
  floor: '',
  measures,
  photos,
});
const options = { generator: 'Room Scanner test', engineVersion: 'phone-test', now: new Date('2026-01-02T03:04:05Z') };

/** Accessor data of a GLB written by `meshGlb`, as typed arrays. */
function attributes(bytes: Uint8Array) {
  const { json, bin } = readGlb(bytes);
  const accessors = json.accessors as { bufferView: number; count: number }[];
  const views = json.bufferViews as { byteOffset: number; byteLength: number }[];
  const slice = (i: number) => {
    const v = views[accessors[i].bufferView];
    return bin!.slice(v.byteOffset, v.byteOffset + v.byteLength).buffer;
  };
  return {
    json,
    positions: new Float32Array(slice(0)),
    /** Back to sRGB bytes, as in the photos. */
    colors: Uint8Array.from(new Float32Array(slice(2)), (c) =>
      Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)),
    ),
    indices: new Uint32Array(slice(3)),
  };
}

describe('placeObject', () => {
  it('finds the turn of the footprint, the longest side and the base', () => {
    // Corners of a 4 × 1 × 2 box turned 30° about Y, its base at y = 5.
    const yaw = Math.PI / 6;
    const pts: number[] = [];
    for (const x of [-2, 2])
      for (const y of [5, 6])
        for (const z of [-1, 1]) {
          pts.push(Math.cos(yaw) * x - Math.sin(yaw) * z, y, Math.sin(yaw) * x + Math.cos(yaw) * z);
        }
    const place = placeObject(Float32Array.from(pts));
    expect(place.long).toBeCloseTo(4, 1);
    expect(place.short).toBeCloseTo(2, 1);
    expect(place.height).toBeCloseTo(1, 1);
    const moved = toObjectFrame(Float32Array.from(pts), place, 0.5);
    for (let i = 0; i < moved.length; i += 3) {
      expect(Math.abs(moved[i])).toBeCloseTo(1, 1);
      expect([0, 0.5]).toContainEqual(Math.round(moved[i + 1] * 100) / 100);
      expect(Math.abs(moved[i + 2])).toBeCloseTo(0.5, 1);
    }
  });
});

describe('meshGlb', () => {
  it('writes a valid indexed, vertex-colored, unlit mesh with our result in extras', () => {
    const glb = meshGlb(
      {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        colors: new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255]),
        indices: new Uint32Array([0, 1, 2]),
      },
      { name: 'tri', generator: 'test', extras: { roomScanner: { app: 'room-scanner', roomId: 'r' } } },
    );
    const { json, positions, colors, indices } = attributes(glb);
    expect(json.extensionsUsed).toEqual(['KHR_materials_unlit']);
    expect((json.accessors as { max?: number[] }[])[0].max).toEqual([1, 1, 0]);
    expect(Array.from(positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(Array.from(colors)).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255]);
    expect(Array.from(indices)).toEqual([0, 1, 2]);
    expect(parseModelResult(json.extras?.roomScanner)?.roomId).toBe('r');
  });

  it('refuses an empty mesh', () => {
    const empty = new Float32Array(0);
    expect(() =>
      meshGlb(
        { positions: empty, normals: empty, colors: new Uint8Array(0), indices: new Uint32Array(0) },
        { name: '', generator: '', extras: {} },
      ),
    ).toThrow();
  });
});

describe('buildObjectModel', () => {
  // The made-up 120 × 60 × 75 cm table, with compass errors of up to 8°.
  const shots: PhoneShot[] = renderOrbit({ width: 120, height: 160, headingNoiseDeg: 8 });
  const steps: string[] = [];
  const model = buildObjectModel(capture([{ key: 'objectLength', valueCm: 120 }]), shots, {
    ...options,
    onProgress: (step) => steps.push(step),
  });

  it('measures the object from one tape value, labelling what it estimated', () => {
    const { dimensions, scale, kind, engine, warnings } = model.result;
    expect(kind).toBe('object');
    expect(engine).toEqual({ version: 'phone-test', gpu: false });
    expect(scale.status).toBe('ESTIMATED');
    expect(scale.sources).toEqual(['objectLength']);
    expect(dimensions.length).toEqual({ valueCm: 120, status: 'MEASURED' });
    expect(dimensions.width.status).toBe('ESTIMATED');
    expect(dimensions.width.valueCm!).toBeGreaterThan(60 * 0.85);
    expect(dimensions.width.valueCm!).toBeLessThan(60 * 1.15);
    expect(dimensions.height.status).toBe('ESTIMATED');
    expect(dimensions.height.valueCm!).toBeGreaterThan(75 * 0.9);
    expect(dimensions.height.valueCm!).toBeLessThan(75 * 1.2);
    expect(warnings).toEqual(['phoneShape']);
    expect(steps).toEqual(expect.arrayContaining(['mapper', 'shape', 'texture', 'analyze']));
  });

  it('writes the mesh standing on y = 0, centered, longest side along X, colored from the photos', () => {
    const { json, positions, colors } = attributes(model.glb);
    expect(parseModelResult(json.extras?.roomScanner)).toEqual(model.result);
    let minY = Infinity;
    let maxX = -Infinity;
    let minX = Infinity;
    let brown = 0;
    let legs = 0;
    for (let v = 0; v < positions.length / 3; v++) {
      const [x, y, z] = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      minY = Math.min(minY, y);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      const [r, g, b] = [colors[v * 3], colors[v * 3 + 1], colors[v * 3 + 2]];
      if (y > 0.72 && r > g + 30 && g > b) brown++;
      // The legs survive: points half way up, near the corners of the footprint.
      if (y > 0.3 && y < 0.45 && Math.abs(Math.abs(x) - 0.55) < 0.08 && Math.abs(Math.abs(z) - 0.25) < 0.08) legs++;
    }
    expect(minY).toBeCloseTo(0, 1);
    expect(maxX - minX).toBeCloseTo(1.2, 1);
    expect(minX + maxX).toBeCloseTo(0, 1);
    expect(brown).toBeGreaterThan(50); // the table top is brown
    expect(legs).toBeGreaterThan(8);
  });

  it('has no real scale without the tape', () => {
    const unscaled = buildObjectModel(capture([{ key: 'objectLength', valueCm: null }]), shots, options);
    expect(unscaled.result.scale.status).toBe('PENDING');
    expect(unscaled.result.dimensions.length.status).toBe('PENDING');
    expect(unscaled.result.outline).toEqual([]);
    expect(unscaled.result.warnings).toContain('noScale');
  });

  it('warns when many photos could not be used', () => {
    const few = buildObjectModel(capture([{ key: 'objectLength', valueCm: 120 }], 100), shots, options);
    expect(few.result.warnings).toContain('fewRegistered');
    expect(few.result.stats).toMatchObject({ photos: 100, registered: 48 });
  });

  it('fails clearly without enough photos or when the object is never found', () => {
    const fail = (list: PhoneShot[]) => {
      try {
        buildObjectModel(capture([]), list, options);
      } catch (error) {
        return (error as PhoneProcessError).code;
      }
      return null;
    };
    expect(fail(shots.slice(0, 5))).toBe('noSensors');
    const blank = shots.map((s) => ({ ...s, mask: { ...s.mask, data: new Uint8Array(s.mask.data.length) } }));
    expect(fail(blank)).toBe('objectNotFound');
  });
});

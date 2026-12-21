import { afterEach, describe, expect, it } from 'vitest';
import { closeDb, listObjects, listRooms, newObject, newProject, newRoom, saveProject, saveRoom } from '../src/db';
import { boxFromObject } from '../src/furniture';
import { parseModelResult, type Dimension } from '../src/model-format';
import { isObjectScan, OBJECT_LIBRARY_ID, objectModesOffered } from '../src/objects';

const dims = (length: Dimension, width: Dimension, height: Dimension) => ({ dimensions: { length, width, height } });
const measured = (valueCm: number): Dimension => ({ valueCm, status: 'MEASURED' });
const estimated = (valueCm: number): Dimension => ({ valueCm, status: 'ESTIMATED' });
const pending: Dimension = { valueCm: null, status: 'PENDING' };
const OUTLINE: [number, number][] = [
  [-2, -1.5],
  [2, -1.5],
  [2, 1.5],
  [-2, 1.5],
];

describe('object library', () => {
  afterEach(async () => {
    await closeDb();
    indexedDB.deleteDatabase('room-scanner');
  });

  it('keeps objects apart from every project', async () => {
    const project = newProject('Sample house');
    await saveProject(project);
    await saveRoom(newRoom(project.id, 'Kitchen', '1'));
    const table = newObject('  Dining table ');
    await saveRoom(table);
    expect(table).toMatchObject({ projectId: OBJECT_LIBRARY_ID, kind: 'object', name: 'Dining table', floor: '' });
    expect(table.measures.map((m) => m.key)).toEqual(['objectLength', 'objectWidth', 'objectHeight']);
    expect((await listObjects()).map((o) => o.id)).toEqual([table.id]);
    expect((await listRooms(project.id)).map((r) => r.name)).toEqual(['Kitchen']);
  });

  it('tells objects from spaces', () => {
    expect(isObjectScan(newObject('Chair'))).toBe(true);
    expect(newObject('Mug', 0, 'hand').objectMode).toBe('hand');
    expect(newObject('Chair').objectMode).toBeUndefined();
    const block = newObject('Block', 0, 'mat');
    expect(block.objectMode).toBe('mat');
    // The mat gives the scale: no tape value is required.
    expect(block.measures.map((m) => [m.key, m.required])).toEqual([
      ['objectLength', false],
      ['objectWidth', false],
      ['objectHeight', false],
    ]);
    expect(isObjectScan(newRoom('p1', 'Kitchen', '1'))).toBe(false);
  });
});

describe('boxFromObject', () => {
  it('makes a box of the object’s own size, in the middle of the space', () => {
    const box = boxFromObject('obj-1', 'Dining table', dims(measured(180), measured(90), measured(75)), [], OUTLINE);
    expect(box).toEqual({
      id: 'object-1',
      label: 'Dining table',
      x: 0,
      z: 0,
      sx: 1.8,
      sy: 0.75,
      sz: 0.9,
      yawDeg: 0,
      status: 'MEASURED',
      source: 'user',
      objectId: 'obj-1',
    });
  });

  it('is ESTIMATED unless all three sizes were taped, and gets a free id', () => {
    const first = boxFromObject('a', 'A', dims(measured(100), estimated(50), estimated(40)), [], OUTLINE)!;
    const second = boxFromObject('a', 'A', dims(measured(100), estimated(50), estimated(40)), [first], OUTLINE)!;
    expect(first.status).toBe('ESTIMATED');
    expect(second.id).toBe('object-2');
  });

  it('refuses an object without scale: sizes are never guessed', () => {
    expect(boxFromObject('a', 'A', dims(measured(100), pending, pending), [], OUTLINE)).toBeNull();
  });

  it('survives a round trip through the model file', () => {
    const box = boxFromObject('obj-9', 'Chair', dims(measured(50), measured(50), measured(90)), [], OUTLINE)!;
    const result = parseModelResult({ app: 'room-scanner', roomId: 'r', objects: [box, { ...box, objectId: 7 }] });
    expect(result?.objects[0].objectId).toBe('obj-9');
    expect(result?.objects[1]).not.toHaveProperty('objectId');
  });
});

describe('objectModesOffered', () => {
  it('offers AR first and the mat for small objects where AR tracking works', () => {
    expect(objectModesOffered(true, false)).toEqual({ shown: ['ar', 'mat'], folded: [], chosen: 'ar' });
  });

  it('offers the mat and walking round without AR', () => {
    expect(objectModesOffered(false, false)).toEqual({ shown: ['mat', 'orbit'], folded: [], chosen: 'mat' });
  });

  it('keeps turning it in the hand for developers only', () => {
    expect(objectModesOffered(true, true)).toEqual({ shown: ['ar', 'mat'], folded: ['orbit', 'hand'], chosen: 'ar' });
    expect(objectModesOffered(false, true).folded).toEqual(['hand']);
    for (const ar of [true, false]) {
      const { shown, folded } = objectModesOffered(ar, false);
      expect([...shown, ...folded]).not.toContain('hand');
    }
  });
});

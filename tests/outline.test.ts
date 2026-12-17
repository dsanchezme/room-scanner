import { describe, expect, it } from 'vitest';
import { OBJECT_CATEGORY, outlineFromCategories } from '../src/outline';

describe('outline from the model', () => {
  it('keeps the object category and resizes to the asked size', () => {
    const o = OBJECT_CATEGORY;
    const categories = { width: 4, height: 2, data: Uint8Array.from([255, o, o, 255, 255, o, o, 255]) };
    const mask = outlineFromCategories(categories, { width: 2, height: 1 });
    expect(mask.width).toBe(2);
    expect(mask.height).toBe(1);
    expect(Array.from(outlineFromCategories(categories, { width: 4, height: 2 }).data)).toEqual([
      0, 1, 1, 0, 0, 1, 1, 0,
    ]);
  });
});

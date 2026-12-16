import { describe, expect, it } from 'vitest';
import { KIND_PROFILES, SPACE_KINDS, kindOf } from '../src/kinds';
import { measuresFor, MEASURE_KEYS } from '../src/db';

describe('space kinds', () => {
  it('only uses known measurement keys, without duplicates', () => {
    for (const kind of SPACE_KINDS) {
      const keys = KIND_PROFILES[kind].measures.map((m) => m.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(MEASURE_KEYS).toContain(key);
    }
  });

  it('gives every kind at least one required measurement for scale', () => {
    for (const kind of SPACE_KINDS) expect(KIND_PROFILES[kind].measures.some((m) => m.required)).toBe(true);
  });

  it('defines places for sphere kinds and passes for path kinds', () => {
    for (const kind of SPACE_KINDS) {
      const profile = KIND_PROFILES[kind];
      if (profile.pattern === 'sphere') expect(profile.recommendedSpots).toBeGreaterThan(0);
      else expect(profile.passes.length).toBeGreaterThan(0);
    }
  });

  it('asks stairs for step rise, run and width, and no ceiling-to-floor room size', () => {
    const stairs = measuresFor('stairs');
    expect(stairs.filter((m) => m.required).map((m) => m.key)).toEqual(['stepRise', 'stepRun', 'stairWidth']);
    expect(stairs.every((m) => m.valueCm === null)).toBe(true);
  });

  it('does not ask an outdoor space for a ceiling height', () => {
    expect(measuresFor('outdoor').map((m) => m.key)).not.toContain('height');
  });

  it('treats a space without kind as a room', () => {
    expect(kindOf({})).toBe('room');
    expect(kindOf({ kind: 'facade' })).toBe('facade');
  });
});

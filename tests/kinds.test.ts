import { describe, expect, it } from 'vitest';
import {
  CAPTURE_KINDS,
  HAND_PROFILE,
  hasRings,
  KIND_PROFILES,
  MAT_PROFILE,
  SPACE_KINDS,
  kindOf,
  profileOf,
} from '../src/kinds';
import { measuresFor, MEASURE_KEYS } from '../src/db';

describe('space kinds', () => {
  it('only uses known measurement keys, without duplicates', () => {
    for (const kind of CAPTURE_KINDS) {
      const keys = KIND_PROFILES[kind].measures.map((m) => m.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(MEASURE_KEYS).toContain(key);
    }
  });

  it('gives every kind at least one required measurement for scale', () => {
    for (const kind of CAPTURE_KINDS) expect(KIND_PROFILES[kind].measures.some((m) => m.required)).toBe(true);
  });

  it('defines places for sphere kinds, passes for path kinds and rings for orbit kinds', () => {
    for (const kind of CAPTURE_KINDS) {
      const profile = KIND_PROFILES[kind];
      if (profile.pattern === 'sphere') expect(profile.recommendedSpots).toBeGreaterThan(0);
      else if (profile.pattern === 'path') expect(profile.passes.length).toBeGreaterThan(0);
      else expect(profile.rings.length).toBeGreaterThan(0);
    }
  });

  it('keeps the object out of the kinds offered for a space', () => {
    expect(SPACE_KINDS).not.toContain('object');
    expect(KIND_PROFILES.object.pattern).toBe('orbit');
  });

  it('scans an object in rings whose heights do not leave gaps, each with room to spare', () => {
    const rings = [...KIND_PROFILES.object.rings].sort((a, b) => a.pitchDeg - b.pitchDeg);
    for (let i = 1; i < rings.length; i++) {
      expect(rings[i - 1].pitchDeg + rings[i - 1].toleranceDeg).toBeGreaterThanOrEqual(
        rings[i].pitchDeg - rings[i].toleranceDeg,
      );
    }
    for (const ring of rings) expect(ring.minShots).toBeLessThan(ring.slots);
  });

  it('asks an object for its longest side, and its width and height as optional', () => {
    expect(measuresFor('object').map((m) => [m.key, m.required])).toEqual([
      ['objectLength', true],
      ['objectWidth', false],
      ['objectHeight', false],
    ]);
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

describe('profileOf', () => {
  it('scans an object in the hand with its own plan, and everything else by kind', () => {
    expect(profileOf({ kind: 'object', objectMode: 'hand' })).toBe(HAND_PROFILE);
    expect(profileOf({ kind: 'object' })).toBe(KIND_PROFILES.object);
    expect(profileOf({ kind: 'room', objectMode: 'hand' })).toBe(KIND_PROFILES.room);
    expect(profileOf({})).toBe(KIND_PROFILES.room);
  });

  it('turns the object three ways and asks for the same tape values as walking around it', () => {
    expect(HAND_PROFILE.pattern).toBe('hand');
    expect(HAND_PROFILE.turns.map((t) => t.id)).toEqual(['upright', 'side', 'flipped']);
    expect(HAND_PROFILE.measures).toEqual(KIND_PROFILES.object.measures);
  });
});

describe('the scan mat plan', () => {
  it('goes round the object in rings, read from the mat, and needs no tape', () => {
    expect(profileOf({ kind: 'object', objectMode: 'mat' })).toBe(MAT_PROFILE);
    expect(profileOf({ kind: 'room', objectMode: 'mat' })).toBe(KIND_PROFILES.room);
    expect(MAT_PROFILE.pattern).toBe('mat');
    expect(hasRings('mat')).toBe(true);
    expect(hasRings('orbit')).toBe(true);
    expect(hasRings('hand')).toBe(false);
    expect(MAT_PROFILE.rings.map((r) => r.id)).toEqual(['middle', 'high', 'low']);
    // Markers seen from too low cannot be read.
    expect(Math.max(...MAT_PROFILE.rings.map((r) => r.pitchDeg + r.toleranceDeg))).toBeLessThanOrEqual(-14);
    expect(MAT_PROFILE.measures.every((m) => !m.required)).toBe(true);
  });
});

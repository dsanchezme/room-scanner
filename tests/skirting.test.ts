import { afterEach, describe, expect, it } from 'vitest';
import { rememberedSkirting, rememberSkirting, skirtingMeters } from '../src/views/common';

afterEach(() => localStorage.clear());

describe("the skirting board's height typed in the developer tests", () => {
  it('reads centimeters as meters, and nothing out of a skirting’s range', () => {
    expect(skirtingMeters('10')).toBeCloseTo(0.1, 9);
    expect(skirtingMeters('7.5')).toBeCloseTo(0.075, 9);
    expect(skirtingMeters('')).toBeNull();
    expect(skirtingMeters('0')).toBeNull();
    expect(skirtingMeters('55')).toBeNull();
    expect(skirtingMeters('abc')).toBeNull();
  });

  it('is remembered on the phone once typed, and forgotten when cleared', () => {
    expect(rememberedSkirting()).toBe('');
    rememberSkirting('10');
    expect(rememberedSkirting()).toBe('10');
    rememberSkirting('');
    expect(rememberedSkirting()).toBe('');
  });
});

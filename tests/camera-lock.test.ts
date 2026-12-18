import { describe, expect, it } from 'vitest';
import { lockAtFirstPhoto, usePhotoMode } from '../src/camera-lock';

const full = {
  focusMode: ['continuous', 'single-shot', 'manual'],
  focusDistance: { min: 0.05, max: 10 },
  whiteBalanceMode: ['continuous', 'manual'],
  colorTemperature: { min: 2500, max: 7500 },
};
const settings = { focusDistance: 0.45, colorTemperature: 4800 };

describe('lockAtFirstPhoto', () => {
  it('locks focus and white balance for an object', () => {
    for (const pattern of ['orbit', 'hand', 'mat', 'ar'] as const) {
      expect(lockAtFirstPhoto(pattern, full, settings)).toEqual({
        focusMode: 'manual',
        focusDistance: 0.45,
        whiteBalanceMode: 'manual',
        colorTemperature: 4800,
      });
    }
  });

  it('keeps focusing in a room, where distances change, but locks white balance', () => {
    for (const pattern of ['sphere', 'path'] as const) {
      expect(lockAtFirstPhoto(pattern, full, settings)).toEqual({ whiteBalanceMode: 'manual', colorTemperature: 4800 });
    }
  });

  it('asks for nothing the camera cannot do or does not report', () => {
    expect(lockAtFirstPhoto('mat', {}, settings)).toEqual({});
    expect(lockAtFirstPhoto('mat', { focusMode: ['continuous'] }, settings)).toEqual({});
    expect(lockAtFirstPhoto('mat', full, {})).toEqual({});
    expect(lockAtFirstPhoto('mat', full, { focusDistance: 50, colorTemperature: 100 })).toEqual({});
  });
});

describe('usePhotoMode', () => {
  it('uses photo mode when the browser has it and the scan has no video frames', () => {
    expect(usePhotoMode(true, [])).toBe(true);
    expect(usePhotoMode(true, ['photo', undefined])).toBe(true);
  });

  it('sticks to video frames once a photo of the scan came from the video', () => {
    expect(usePhotoMode(true, ['photo', 'video'])).toBe(false);
    expect(usePhotoMode(false, [])).toBe(false);
  });
});

import type { CapturePattern } from './kinds';
import type { PhotoSource } from './photo-camera';

/**
 * Keeps the photos of one scan alike, so the reconstruction sees one camera: the same lens
 * settings, the same colors and the same size. Pure: `capture.ts` reads the camera's
 * capabilities and settings, asks this what to change, and applies it.
 *
 * - Focus: refocusing moves the lens and changes the focal length a little ("focus breathing"),
 *   which the reconstruction then has to guess photo by photo. An object stays at about the same
 *   distance, so its focus is locked where it is at the first photo. A room is seen from 30 cm to
 *   5 m, so its focus keeps adjusting.
 * - White balance: locked at the first photo for every scan, so a wall keeps one color.
 * - Exposure: left automatic. Locked exposure turns a room with a window into dark photos, and
 *   the dense step copes with brightness changes far better than with blur or noise.
 */

/** What the browser says the camera can do (`MediaStreamTrack.getCapabilities()`), the part used here. */
export interface LockCapabilities {
  focusMode?: readonly string[];
  focusDistance?: { min: number; max: number };
  whiteBalanceMode?: readonly string[];
  colorTemperature?: { min: number; max: number };
}

/** The camera's current settings (`MediaStreamTrack.getSettings()`), the part used here. */
export interface LockSettings {
  focusDistance?: number;
  colorTemperature?: number;
}

/** Constraints to apply (`applyConstraints({ advanced: [lock] })`); empty when nothing can or should be locked. */
export interface CameraLock {
  focusMode?: 'manual';
  focusDistance?: number;
  whiteBalanceMode?: 'manual';
  colorTemperature?: number;
}

/** Patterns where the camera stays at about one distance from what it films. */
const FIXED_DISTANCE: readonly CapturePattern[] = ['orbit', 'hand', 'mat', 'ar'];

const within = (v: number | undefined, range: { min: number; max: number } | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v) && !!range && v >= range.min && v <= range.max;

/** What to lock at the first photo of a scan with `pattern`, given what the camera supports. */
export function lockAtFirstPhoto(
  pattern: CapturePattern,
  capabilities: LockCapabilities,
  settings: LockSettings,
): CameraLock {
  const lock: CameraLock = {};
  if (
    FIXED_DISTANCE.includes(pattern) &&
    capabilities.focusMode?.includes('manual') &&
    within(settings.focusDistance, capabilities.focusDistance)
  ) {
    lock.focusMode = 'manual';
    lock.focusDistance = settings.focusDistance;
  }
  if (
    capabilities.whiteBalanceMode?.includes('manual') &&
    within(settings.colorTemperature, capabilities.colorTemperature)
  ) {
    lock.whiteBalanceMode = 'manual';
    lock.colorTemperature = settings.colorTemperature;
  }
  return lock;
}

/**
 * Whether the scan should take its photos with the camera's photo mode (`takePhoto`, full
 * resolution) or as frames of the live video: photo mode if the browser has it, unless a photo of
 * this scan already came from the video (photo mode failed once, or on an earlier visit). Mixing
 * the two gives photos of different sizes and lenses, which the reconstruction treats as two cameras.
 */
export function usePhotoMode(hasImageCapture: boolean, earlier: readonly (PhotoSource | undefined)[]): boolean {
  return hasImageCapture && !earlier.includes('video');
}

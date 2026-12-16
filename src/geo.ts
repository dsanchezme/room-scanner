import type { GeoPoint } from './projects';

/**
 * Thin wrapper over the browser Geolocation API. Resolves to null when the user denies
 * permission, the device has no fix in time, or the API is missing. Never throws.
 */
export function currentPosition(timeoutMs = 10_000): Promise<GeoPoint | null> {
  if (!('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude, accuracyM: coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 5 * 60_000 },
    );
  });
}

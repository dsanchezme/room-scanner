/**
 * Pure helpers for projects (a named group of spaces, e.g. "My house") and their location.
 *
 * Location is only used on this device to suggest which project a new space belongs to.
 * It is never exported or uploaded.
 */

/** A device position, as reported by the browser's Geolocation API. */
export interface GeoPoint {
  lat: number;
  lon: number;
  /** Radius of 68 % confidence, in metres. */
  accuracyM: number;
}

export interface ProjectLike {
  id: string;
  location?: GeoPoint;
}

/** A space counts as "here" when it is this close to a project, plus both fixes' accuracy. */
export const NEARBY_RADIUS_M = 100;

/** Fixes worse than this (e.g. coarse network location) are too vague to match a building. */
export const MAX_USEFUL_ACCURACY_M = 500;

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance between two points, in metres (haversine formula). */
export function distanceMeters(a: Pick<GeoPoint, 'lat' | 'lon'>, b: Pick<GeoPoint, 'lat' | 'lon'>): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Returns the project closest to `here`, if it is plausibly the same place; otherwise null.
 * Projects without a location, and fixes that are too inaccurate, never match.
 */
export function suggestProject<P extends ProjectLike>(projects: readonly P[], here: GeoPoint | null): P | null {
  if (!here || here.accuracyM > MAX_USEFUL_ACCURACY_M) return null;
  let best: P | null = null;
  let bestDistance = Infinity;
  for (const project of projects) {
    const there = project.location;
    if (!there || there.accuracyM > MAX_USEFUL_ACCURACY_M) continue;
    const distance = distanceMeters(here, there);
    const limit = NEARBY_RADIUS_M + here.accuracyM + there.accuracyM;
    if (distance <= limit && distance < bestDistance) {
      best = project;
      bestDistance = distance;
    }
  }
  return best;
}

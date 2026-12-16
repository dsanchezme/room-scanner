import { describe, expect, it } from 'vitest';
import { distanceMeters, MAX_USEFUL_ACCURACY_M, suggestProject, type GeoPoint } from '../src/projects';

const house: GeoPoint = { lat: 4.598056, lon: -74.075833, accuracyM: 10 };

/** Moves a point north by `metres` (1° of latitude ≈ 111.2 km). */
const north = (p: GeoPoint, metres: number, accuracyM = 10): GeoPoint => ({
  lat: p.lat + metres / 111_195,
  lon: p.lon,
  accuracyM,
});

describe('distanceMeters', () => {
  it('is zero for the same point', () => expect(distanceMeters(house, house)).toBe(0));

  it('measures one degree of longitude on the equator as about 111.2 km', () => {
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(111_195, -1);
  });

  it('measures 100 m north as 100 m', () => {
    expect(distanceMeters(house, north(house, 100))).toBeCloseTo(100, 0);
  });
});

describe('suggestProject', () => {
  const home = { id: 'home', location: house };
  const office = { id: 'office', location: north(house, 2_000) };
  const noLocation = { id: 'none' };

  it('picks the project at the current place', () => {
    expect(suggestProject([office, home, noLocation], north(house, 30))?.id).toBe('home');
  });

  it('picks the closest project when two are near', () => {
    const neighbour = { id: 'neighbour', location: north(house, 60) };
    expect(suggestProject([neighbour, home], north(house, 10))?.id).toBe('home');
  });

  it('returns null when nothing is near', () => {
    expect(suggestProject([home, office], north(house, 800))).toBeNull();
  });

  it('allows for the accuracy of both fixes', () => {
    expect(suggestProject([home], north(house, 150, 10))).toBeNull();
    expect(suggestProject([home], north(house, 150, 60))?.id).toBe('home');
  });

  it('ignores missing or too vague positions', () => {
    expect(suggestProject([home], null)).toBeNull();
    expect(suggestProject([home], { ...house, accuracyM: MAX_USEFUL_ACCURACY_M + 1 })).toBeNull();
    const vague = { id: 'vague', location: { ...house, accuracyM: MAX_USEFUL_ACCURACY_M + 1 } };
    expect(suggestProject([vague], house)).toBeNull();
  });
});

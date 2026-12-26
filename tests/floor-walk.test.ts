import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import { clock, freeName, mapView, WalkTally } from '../src/floor-walk';

/** A camera at (x, 1.4, z), looking ahead. */
const at = (x: number, z: number): ArPlace => ({
  view: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1.4, z, 1],
  projection: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, -1, -1, 0, 0, -0.02, 0],
});

describe('WalkTally', () => {
  it('counts time and meters walked, and keeps the route every 20 cm', () => {
    const tally = new WalkTally();
    // 3 m in a straight line, a frame every 100 ms, 5 cm a frame.
    for (let i = 0; i <= 60; i++) tally.add(at(i * 0.05, 0), i * 100, 0, false);
    expect(tally.seconds).toBeCloseTo(6, 5);
    expect(tally.meters).toBeCloseTo(3, 5);
    // A point every 20 to 25 cm (frames are 5 cm apart).
    expect(tally.route.length).toBeGreaterThanOrEqual(13);
    expect(tally.route.length).toBeLessThanOrEqual(16);
    expect(tally.route.every((p) => p.room === 0)).toBe(true);
  });

  it('leaves paused time and long gaps out, and does not count jumps of the tracking', () => {
    const tally = new WalkTally();
    tally.add(at(0, 0), 0, 0, false);
    tally.add(at(0.1, 0), 100, 0, false);
    tally.add(at(0.2, 0), 5000, 0, true); // paused for 5 s
    tally.add(at(0.3, 0), 5100, 0, false);
    tally.add(at(0.4, 0), 9000, 0, false); // the app was in the background
    tally.add(at(3.4, 0), 9100, 0, false); // the tracking jumped 3 m
    expect(tally.seconds).toBeCloseTo(0.3, 5);
    expect(tally.meters).toBeCloseTo(0.2, 5);
  });

  it('starts a new piece of route when the room changes', () => {
    const tally = new WalkTally();
    tally.add(at(0, 0), 0, 0, false);
    tally.add(at(0.05, 0), 100, 1, false);
    expect(tally.route.map((p) => p.room)).toEqual([0, 1]);
  });
});

describe('room names', () => {
  it('adds the first free number to a name already on the floor', () => {
    expect(freeName('Kitchen', ['Living room'])).toBe('Kitchen');
    expect(freeName(' Bedroom ', ['bedroom', 'Bedroom 2'])).toBe('Bedroom 3');
  });
});

describe('clock and map', () => {
  it('shows minutes and seconds', () => {
    expect(clock(427.9)).toBe('7:07');
    expect(clock(0)).toBe('0:00');
  });

  it('fits the route in the map, centered, at least 4 m across', () => {
    const view = mapView(
      [
        [0, 0],
        [10, 2],
      ],
      100,
    );
    expect(view([5, 1])).toEqual([50, 50]);
    expect(view([0, 0])[0]).toBeCloseTo(12, 5);
    expect(view([10, 0])[0]).toBeCloseTo(88, 5);
    // A few steps do not fill it.
    const near = mapView([[0, 0]], 100);
    expect(near([1, 0])[0]).toBeCloseTo(50 + 76 / 4, 5);
  });
});

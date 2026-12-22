import { describe, expect, it } from 'vitest';
import type { ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import type { SessionTrace } from '../src/room-trace';
import { flatCells, insideOutline, mapFit, RoomCoverage } from '../src/wall-coverage';

/**
 * A phone held upright at `c`, looking along heading `headingDeg` (clockwise from −Z) and
 * `pitchDeg`, with a phone's lens: about 50° across and 65° up and down.
 */
function place(c: Vec3, headingDeg: number, pitchDeg = 0): ArPlace {
  const [h, p] = [(headingDeg * Math.PI) / 180, (pitchDeg * Math.PI) / 180];
  const forward = [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
  const right = [Math.cos(h), 0, Math.sin(h)];
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return {
    view: [...right, 0, ...up, 0, ...forward.map((v) => -v), 0, ...c, 1],
    projection: [2.14, 0, 0, 0, 0, 1.57, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0],
  };
}

const trace = (corners: [number, number][], heightM: number | null = 2.5): SessionTrace => ({
  floorY: -1.2,
  corners: corners.map(([x, z]): Vec3 => [x, -1.2, z]),
  heightM,
  openings: [],
  openingsMarked: true,
});

// 4 × 3 m, traced clockwise seen from above (the order a user may go round).
const RECT = trace([
  [-2, -1.5],
  [2, -1.5],
  [2, 1.5],
  [-2, 1.5],
]);
const EYE = 0.2; // a phone held 1.4 m above the floor

/** A walk round the room: from five places, turning all round, level, then down, then up. */
function walk(coverage: RoomCoverage, pitches = [0, -50, 50]) {
  const spots: Vec3[] = [
    [0, EYE, 0],
    [-1, EYE, -0.7],
    [1, EYE, -0.7],
    [1, EYE, 0.7],
    [-1, EYE, 0.7],
  ];
  for (const pitch of pitches)
    for (const c of spots) for (let h = 0; h < 360; h += 30) coverage.add(place(c, h, pitch));
}

/** Walking along each wall a meter in front of it, facing it, a photo every 25 cm as the walk takes them. */
function alongWalls(coverage: RoomCoverage, pitch: number) {
  for (let x = -2; x <= 2; x += 0.25) {
    coverage.add(place([x, EYE, -0.5], 0, pitch));
    coverage.add(place([x, EYE, 0.5], 180, pitch));
  }
  for (let z = -1.5; z <= 1.5; z += 0.25) {
    coverage.add(place([1, EYE, z], 90, pitch));
    coverage.add(place([-1, EYE, z], 270, pitch));
  }
}

describe('coverage of a traced room', () => {
  it('starts with nothing seen and the first wall missing', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    expect(coverage.progress()).toBe(0);
    expect(coverage.missing()).toEqual({ kind: 'wall', wall: 0 });
    expect(coverage.targets()).toHaveLength(6);
  });

  it('is complete after a walk round the room, looking down and up as well', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    walk(coverage);
    expect(coverage.missing()).toBeNull();
    expect(coverage.progress()).toBe(1);
    for (const target of coverage.targets()) expect(coverage.state(target)).toBe('done');
  });

  it('does not count the floor and the ceiling from photos taken level: it asks to look down, then up', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    walk(coverage, [0]);
    expect(coverage.share({ kind: 'floor' })).toBe(0);
    expect(coverage.share({ kind: 'ceiling' })).toBe(0);
    walk(coverage, [-50]);
    expect(coverage.state({ kind: 'floor' })).toBe('done');
    expect(coverage.share({ kind: 'ceiling' })).toBe(0);
    walk(coverage, [50]);
    expect(coverage.missing()).toBeNull();
  });

  it('needs a wall filmed top to bottom: level from a meter away is not enough', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    alongWalls(coverage, 0);
    alongWalls(coverage, 0);
    expect(coverage.state({ kind: 'wall', wall: 0 })).toBe('partly');
  });

  it('says when a wall lacks only its top or its bottom, as a narrow kitchen leaves it', () => {
    // 3.5 × 2 m: a phone in the middle is a meter from each long wall.
    const kitchen = trace([
      [-1.75, -1],
      [1.75, -1],
      [1.75, 1],
      [-1.75, 1],
    ]);
    const coverage = RoomCoverage.of(kitchen, false)!;
    // Nothing seen yet: the whole wall is missing, not a part of it.
    expect(coverage.wallGap(0)).toBeNull();
    const pass = (pitch: number) => {
      for (let x = -1.5; x <= 1.5; x += 0.25) {
        coverage.add(place([x, EYE, 0], 0, pitch));
        coverage.add(place([x, EYE, 0], 180, pitch));
      }
    };
    // Walking along it straight on with the phone level sees only its middle band.
    pass(0);
    expect(coverage.state({ kind: 'wall', wall: 0 })).toBe('partly');
    const first = coverage.wallGap(0);
    expect(first === 'top' || first === 'bottom').toBe(true);
    // Tilting as asked fills that part, and then the other one is asked for.
    pass(first === 'top' ? 30 : -30);
    expect(coverage.wallGap(0)).toBe(first === 'top' ? 'bottom' : 'top');
    pass(first === 'top' ? -30 : 30);
    expect(coverage.state({ kind: 'wall', wall: 0 })).toBe('done');
    expect(coverage.state({ kind: 'wall', wall: 2 })).toBe('done');
    expect(coverage.wallGap(0)).toBeNull();
    // The floor and the ceiling have no top or bottom.
    expect(coverage.wallGap(9)).toBeNull();
  });

  it('asks for the floor once the walls are filmed from close, tilting up and down', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    alongWalls(coverage, 25);
    alongWalls(coverage, -25);
    for (let wall = 0; wall < 4; wall++) expect(coverage.state({ kind: 'wall', wall })).toBe('done');
    expect(coverage.missing()).toEqual({ kind: 'floor' });
    alongWalls(coverage, -60);
    expect(coverage.missing()).toBeNull();
  });

  it('points at the wall seen least', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    // Only facing the first two walls (heading 0 is −Z, the first wall; 90 is +X, the second).
    for (const c of [[0, EYE, 0] as Vec3, [0.3, EYE, 0.3] as Vec3]) {
      for (const h of [-30, 0, 30, 60, 90, 120]) coverage.add(place(c, h));
    }
    expect(coverage.share({ kind: 'wall', wall: 0 })).toBeGreaterThan(0.5);
    expect(coverage.share({ kind: 'wall', wall: 3 })).toBe(0);
    expect(coverage.missing()).toEqual({ kind: 'wall', wall: 3 });
    expect(coverage.progress()).toBeGreaterThan(0);
    expect(coverage.progress()).toBeLessThan(0.6);
  });

  it('needs two photos of a wall, not one', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    coverage.add(place([0, EYE, 0.5], 0));
    expect(coverage.share({ kind: 'wall', wall: 0 })).toBe(0);
    coverage.add(place([0.2, EYE, 0.5], 0));
    expect(coverage.share({ kind: 'wall', wall: 0 })).toBeGreaterThan(0.3);
  });

  it('does not count a wall seen edge on', () => {
    const coverage = RoomCoverage.of(RECT, false)!;
    // Standing near the first wall and looking along it.
    for (let i = 0; i < 3; i++) coverage.add(place([-1.5 + i * 0.1, EYE, -1.3], 90));
    expect(coverage.share({ kind: 'wall', wall: 0 })).toBeLessThan(0.05);
  });

  it('does not count a wall hidden behind the inner corner of an L', () => {
    // An L: 5 × 4 m with the corner x > 3, z > 2 cut out.
    const coverage = RoomCoverage.of(
      trace([
        [0, 0],
        [5, 0],
        [5, 2],
        [3, 2],
        [3, 4],
        [0, 4],
      ]),
      false,
    )!;
    // From the far end of the long arm, looking along it towards x = 5: the wall at z = 4 beyond x = 3 is not there,
    // and the short wall from (3, 2) to (3, 4) faces away. Looking at the wall (5, 0)–(5, 2) sees it.
    for (const c of [[0.5, EYE, 3.5] as Vec3, [0.7, EYE, 3.2] as Vec3]) coverage.add(place(c, 110));
    // The far end wall (x = 5) is behind the inner corner from there.
    expect(coverage.share({ kind: 'wall', wall: 1 })).toBe(0);
  });

  it('counts a wall only up to a sloping ceiling', () => {
    // 2.5 m high over the wall at z = −1.5, 1 m over the one at z = 1.5.
    const sloped = RoomCoverage.of({ ...RECT, cornerHeightsM: [2.5, 2.5, 1, 1] }, false)!;
    const flat = RoomCoverage.of(RECT, false)!;
    for (const coverage of [sloped, flat]) alongWalls(coverage, -50);
    // Looking down from a meter away sees the low wall whole, but not a full-height one.
    expect(sloped.state({ kind: 'wall', wall: 2 })).toBe('done');
    expect(flat.share({ kind: 'wall', wall: 2 })).toBeLessThan(0.6);
    expect(sloped.share({ kind: 'wall', wall: 0 })).toBeLessThan(0.6);
  });

  it('has no ceiling outdoors, and counts without a traced height', () => {
    const outdoor = RoomCoverage.of(
      trace(
        RECT.corners.map((c): [number, number] => [c[0], c[2]]),
        null,
      ),
      true,
    )!;
    expect(outdoor.targets().map((t) => t.kind)).toEqual(['wall', 'wall', 'wall', 'wall', 'floor']);
    walk(outdoor, [0, -50]);
    expect(outdoor.missing()).toBeNull();
  });

  it('asks for no photos of a translucent roof', () => {
    const patio = RoomCoverage.of({ ...RECT, ceiling: 'translucent' }, false)!;
    expect(patio.targets().map((t) => t.kind)).toEqual(['wall', 'wall', 'wall', 'wall', 'floor']);
  });

  it('is not made for fewer than three corners', () => {
    expect(
      RoomCoverage.of(
        trace([
          [0, 0],
          [1, 0],
        ]),
        false,
      ),
    ).toBeNull();
  });
});

describe('cells of the floor', () => {
  it('fill the outline and only the outline', () => {
    const l: Vec3[] = [
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 2],
      [2, 0, 2],
      [2, 0, 4],
      [0, 0, 4],
    ];
    expect(insideOutline(l, 1, 1)).toBe(true);
    expect(insideOutline(l, 3, 3)).toBe(false);
    // 12 m² at 0.5 m cells: 48 cells.
    expect(flatCells(l, 0.5)).toHaveLength(48);
  });
});

describe('the small plan', () => {
  it('fits the room in its box, keeping its proportions and centered', () => {
    const at = mapFit(RECT.corners, 120, 120, 10);
    // 4 m across 100 px: 25 px a meter; 3 m deep is 75 px, centered.
    expect(at(-2, -1.5)).toEqual([10, 22.5]);
    expect(at(2, 1.5)).toEqual([110, 97.5]);
  });
});

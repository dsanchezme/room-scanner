import { describe, expect, it } from 'vitest';
import type { FloorPlan, Vec2 } from '../src/floor-plan';
import { doorSwing, inward, planDxf, planFileName, planSvg, wallPieces } from '../src/plan-export';

const corners: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
const plan: FloorPlan = {
  corners,
  heightM: 2.5,
  openings: [
    { kind: 'door', wall: 0, fromM: 1, toM: 1.9, bottomM: 0, topM: 2.05 },
    { kind: 'window', wall: 2, fromM: 1, toM: 2.5, bottomM: 0.9, topM: 2.1 },
  ],
  createdAt: 1,
  source: 'arTracking',
};
const inside = ([x, y]: Vec2) => x > 0 && x < 4 && y > 0 && y < 3;

describe('walls with their openings cut out', () => {
  it('leaves a gap for each door and window', () => {
    const pieces = wallPieces(plan);
    expect(pieces).toHaveLength(6);
    expect(pieces[0]).toEqual([
      [0, 0],
      [1, 0],
    ]);
    expect(pieces[1][0][0]).toBeCloseTo(1.9);
  });

  it('draws whole walls when there are no openings', () => {
    expect(wallPieces({ ...plan, openings: [] })).toHaveLength(4);
  });
});

describe('which side is the room', () => {
  it.each([
    ['clockwise on the page', corners],
    ['the other way round', [...corners].reverse()],
  ])('points into the room (%s)', (_name, cs) => {
    const p = { ...plan, corners: cs as Vec2[], openings: [] };
    for (let wall = 0; wall < 4; wall++) {
      const [a, b] = [p.corners[wall], p.corners[(wall + 1) % 4]];
      const n = inward(p, wall);
      expect(inside([(a[0] + b[0]) / 2 + n[0] * 0.1, (a[1] + b[1]) / 2 + n[1] * 0.1])).toBe(true);
    }
  });

  it('swings a door into the room, as wide as the door', () => {
    const swing = doorSwing(plan, plan.openings[0]);
    expect(swing.radius).toBeCloseTo(0.9);
    expect(inside(swing.open)).toBe(true);
  });
});

describe('SVG', () => {
  const svg = planSvg(plan, { unit: 'cm', caption: ['Living <room> & co', 'Area 12 m²'] });

  it('is an SVG document in centimeters', () => {
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('</svg>');
    expect(svg).toContain('points="0 0 400 0 400 300 0 300"');
  });

  it('labels every wall with its length', () => {
    expect(svg.match(/>400 cm</g)).toHaveLength(2);
    expect(svg.match(/>300 cm</g)).toHaveLength(2);
  });

  it('draws the walls, the window and the door swing', () => {
    expect(svg.match(/<line /g)).toHaveLength(6 + 1);
    expect(svg).toMatch(/<path d="M 100 0 L 100 90 A 90 90 0 0 [01] 190 0"\/>/);
  });

  it('escapes the caption', () => {
    expect(svg).toContain('Living &lt;room&gt; &amp; co');
    expect(svg).not.toContain('<room>');
  });
});

describe('DXF', () => {
  const dxf = planDxf(plan);
  const pairs = dxf.trimEnd().split('\r\n');

  it('is a complete R12 drawing', () => {
    expect(pairs.slice(0, 4)).toEqual(['  0', 'SECTION', '  2', 'HEADER']);
    expect(dxf).toContain('AC1009');
    expect(pairs.slice(-2)).toEqual(['  0', 'EOF']);
    expect(pairs.length % 2).toBe(0);
  });

  it('has the walls, the door and the window on their layers', () => {
    const entities = (name: string, layer: string) =>
      pairs.filter((v, i) => v === name && pairs[i - 1] === '  0' && pairs[i + 2] === layer).length;
    expect(entities('LINE', 'WALLS')).toBe(6);
    expect(entities('LINE', 'DOORS')).toBe(1);
    expect(entities('ARC', 'DOORS')).toBe(1);
    expect(entities('LINE', 'WINDOWS')).toBe(1);
    expect(entities('TEXT', 'DIMENSIONS')).toBe(4);
  });

  it('turns the page’s y down into DXF’s y up', () => {
    // The wall from (4, 3) to (0, 3) on the page runs at y = −3 in the drawing.
    expect(dxf).toContain(' 20\r\n-3\r\n');
  });
});

describe('arches', () => {
  // A round arch on wall 1 (from 0.5 to 1.7 m) and a flat one on wall 3: gaps with a dashed line over each.
  const withArches: FloorPlan = {
    ...plan,
    openings: [
      ...plan.openings,
      { kind: 'arch', wall: 1, fromM: 0.5, toM: 1.7, bottomM: 0, topM: 2.4, top: 'round', riseM: 0.6 },
      { kind: 'arch', wall: 3, fromM: 1, toM: 2, bottomM: 0, topM: 2.1 },
    ],
  };

  it('leaves a gap in the wall for each arch', () => {
    expect(wallPieces(withArches)).toHaveLength(6 + 2);
    // Wall 1 runs (4, 0) → (4, 3): solid up to 0.5 m, then from 1.7 m.
    const onWall1 = wallPieces(withArches).filter(([a, b]) => a[0] === 4 && b[0] === 4);
    expect(onWall1.map(([a, b]) => [a[1], b[1]].map((v) => Math.round(v * 10) / 10))).toEqual([
      [0, 0.5],
      [1.7, 3],
    ]);
  });

  it('draws each arch in the SVG as a dashed line across its gap', () => {
    const svg = planSvg(withArches, { unit: 'cm' });
    const group = svg.split('\n').find((line) => line.includes('stroke-dasharray'))!;
    expect(group.match(/<line /g)).toHaveLength(2);
    expect(group).toContain('<line x1="400" y1="50" x2="400" y2="170"/>');
    // The door's swing stays the only path: an arch has no leaf.
    expect(svg.match(/<path /g)).toHaveLength(1);
  });

  it('puts arches on their own dashed layer in the DXF', () => {
    const pairs = planDxf(withArches).trimEnd().split('\r\n');
    const entities = (name: string, layer: string) =>
      pairs.filter((v, i) => v === name && pairs[i - 1] === '  0' && pairs[i + 2] === layer).length;
    expect(entities('LINE', 'ARCHES')).toBe(2);
    expect(entities('ARC', 'DOORS')).toBe(1);
    // The DASHED line type is defined, and the ARCHES layer uses it.
    const ltype = pairs.findIndex((v, i) => v === 'DASHED' && pairs[i - 2] === 'LTYPE');
    expect(ltype).toBeGreaterThan(0);
    const layer = pairs.findIndex((v, i) => v === 'ARCHES' && pairs[i - 2] === 'LAYER');
    expect(pairs.slice(layer, layer + 7)).toEqual(['ARCHES', ' 70', '0', ' 62', '8', '  6', 'DASHED']);
  });
});

describe('file names', () => {
  it('keeps letters and digits and drops the rest', () => {
    expect(planFileName('Salón 1º / norte', 'svg')).toBe('Salon_1o_norte-plan.svg');
    expect(planFileName('***', 'dxf')).toBe('plan-plan.dxf');
  });
});

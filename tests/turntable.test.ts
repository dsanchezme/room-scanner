import { describe, expect, it } from 'vitest';
import type { Feature, Match } from '../src/features';
import type { Vec3 } from '../src/hull';
import {
  alignTurn,
  apply,
  cubeRotations,
  expRot,
  IDENTITY,
  mul,
  pixelOf,
  rayOf,
  rotAngle,
  spinAngle,
  transpose,
  verticalIn,
  type Lens,
  type Rot,
} from '../src/turntable';

const lens: Lens = { focal: 400, cx: 180, cy: 240 };
const deg = (d: number) => (d * Math.PI) / 180;
const angleBetween = (a: Rot, b: Rot) => rotAngle(mul(a, transpose(b)));

/** Points on a ball of radius 0.12 (object axes), like details on a mug. */
function details(count = 300, seed = 3): Vec3[] {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: count }, () => {
    const z = rnd() * 2 - 1;
    const t = rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    return [0.12 * r * Math.cos(t), 0.12 * z, 0.12 * r * Math.sin(t)] as Vec3;
  });
}

/** One photo: the object turned by `q` with its center at `o` (camera axes). */
function photo(points: Vec3[], q: Rot, o: Vec3) {
  return points.map((p) => {
    const x = apply(q, p);
    const world: Vec3 = [x[0] + o[0], x[1] + o[1], x[2] + o[2]];
    // Seen only where the ball faces the camera.
    const facing = -(x[0] * world[0] + x[1] * world[1] + x[2] * world[2]) > 0;
    const at = pixelOf(lens, world);
    return facing && at ? ({ x: at.x, y: at.y, patch: new Float32Array() } as Feature) : null;
  });
}

function matchesBetween(a: (Feature | null)[], b: (Feature | null)[], noise = 0.4, outliers = 0): Match[] {
  let s = 11;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const out: Match[] = [];
  a.forEach((fa, k) => {
    const fb = b[k];
    if (!fa || !fb) return;
    out.push({ a: fa, b: { ...fb, x: fb.x + (rnd() - 0.5) * noise, y: fb.y + (rnd() - 0.5) * noise }, score: 1 });
  });
  for (let k = 0; k < outliers; k++) {
    out.push({ a: out[k].a, b: { ...out[k].b, x: out[k].b.x + 30 + rnd() * 40, y: out[k].b.y - 20 }, score: 0.9 });
  }
  return out;
}

const view = (o: Vec3) => {
  const at = pixelOf(lens, o)!;
  return { center: at, radius: 0.12 / Math.hypot(...o) };
};

describe('rotations', () => {
  it('composes and inverts', () => {
    const a = expRot([0, deg(30), 0]);
    expect(rotAngle(a)).toBeCloseTo(deg(30));
    expect(angleBetween(mul(a, transpose(a)), IDENTITY)).toBeCloseTo(0);
    expect(angleBetween(mul(expRot([0, deg(10), 0]), expRot([0, deg(20), 0])), a)).toBeLessThan(1e-9);
  });

  it('lists the 24 ways of holding a box', () => {
    const all = cubeRotations();
    expect(all).toHaveLength(24);
    for (const r of all)
      expect(
        Math.abs(
          r[0] * (r[4] * r[8] - r[5] * r[7]) -
            r[1] * (r[3] * r[8] - r[5] * r[6]) +
            r[2] * (r[3] * r[7] - r[4] * r[6]) -
            1,
        ),
      ).toBeLessThan(1e-9);
  });

  it('turns pixels into rays and back', () => {
    const ray = rayOf(lens, 250, 100);
    const at = pixelOf(lens, [ray[0] * 2, ray[1] * 2, ray[2] * 2])!;
    expect(at.x).toBeCloseTo(250);
    expect(at.y).toBeCloseTo(100);
  });
});

describe('spinAngle', () => {
  const points = details();
  const o: Vec3 = [0.01, -0.01, 0.6];

  it.each([17, -22, 4])('measures a turn of %i° about the vertical from matched details', (angle) => {
    const tilt = expRot([deg(-10), 0, 0]); // the phone looks down 10°
    const before = photo(points, tilt, o);
    const after = photo(points, mul(tilt, expRot([0, deg(angle), 0])), o);
    const spin = spinAngle(lens, view(o), view(o), matchesBetween(before, after, 0.4, 10), verticalIn(-10))!;
    expect(spin.deg).toBeCloseTo(angle, 0);
    expect(spin.inliers).toBeGreaterThan(40);
  });

  it('gives up with too few matches', () => {
    expect(spinAngle(lens, view(o), view(o), [], verticalIn(0))).toBeNull();
  });
});

describe('alignTurn', () => {
  it('finds how a later turn is held relative to the first', () => {
    const truth = mul(expRot([deg(90), 0, 0]), expRot([0, deg(13), deg(-6)]));
    const found = alignTurn((g) => -angleBetween(g, truth));
    expect(angleBetween(found.g, truth)).toBeLessThan(deg(2));
  });
});

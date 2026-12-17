import { describe, expect, it } from 'vitest';
import type { GreyImage } from '../src/features';
import { buildHandModel, recenter, type HandShot } from '../src/hand-object';
import type { Mask, Vec3 } from '../src/hull';
import { apply, expRot, mul, transpose, type Rot } from '../src/turntable';
import { maskCentroid } from '../src/hull';

const deg = (d: number) => (d * Math.PI) / 180;
const W = 360;
const H = 480;
const FOCAL = Math.max(W, H) / 2 / Math.tan(deg(33));
/** A 12 × 10 × 8 cm box (x long, y up, z), blotchy so it has details to match. */
const HALF: Vec3 = [0.06, 0.05, 0.04];

/** Grey level of the box's surface at a point: blocks of about 1 cm, made up but repeatable. */
function texture(p: Vec3): number {
  const cell = p.map((v) => Math.floor(v * 90));
  const h = Math.sin(cell[0] * 12.9898 + cell[1] * 78.233 + cell[2] * 37.719) * 43758.5453;
  return 40 + 180 * (h - Math.floor(h));
}

/** Renders the box turned by `q` (object → camera axes) with its center at `o`. */
function render(q: Rot, o: Vec3): { grey: GreyImage; mask: Mask } {
  const qt = transpose(q);
  const origin = apply(qt, [-o[0], -o[1], -o[2]]);
  const data = new Float32Array(W * H).fill(200); // plain light background
  const mask = new Uint8Array(W * H);
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const d = apply(qt, [(px + 0.5 - W / 2) / FOCAL, -(py + 0.5 - H / 2) / FOCAL, 1]);
      let near = -Infinity;
      let far = Infinity;
      for (let k = 0; k < 3; k++) {
        if (Math.abs(d[k]) < 1e-12) {
          if (Math.abs(origin[k]) > HALF[k]) near = Infinity;
          continue;
        }
        const t1 = (-HALF[k] - origin[k]) / d[k];
        const t2 = (HALF[k] - origin[k]) / d[k];
        near = Math.max(near, Math.min(t1, t2));
        far = Math.min(far, Math.max(t1, t2));
      }
      if (near > far || far < 0) continue;
      const p: Vec3 = [origin[0] + d[0] * near, origin[1] + d[1] * near, origin[2] + d[2] * near];
      data[py * W + px] = texture(p);
      mask[py * W + px] = 1;
    }
  }
  return { grey: { width: W, height: H, data }, mask: { width: W, height: H, data: mask } };
}

function shot(turn: number, q: Rot, o: Vec3): HandShot {
  const { grey, mask } = render(q, o);
  const rgba = new Uint8ClampedArray(W * H * 4);
  grey.data.forEach((g, i) => rgba.set([g, g, g, 255], i * 4));
  return { turn, pitchDeg: -8, mask, image: { width: W, height: H, data: rgba }, grey, greyMask: mask };
}

describe('recenter', () => {
  it('moves the outline to the middle of the picture', () => {
    const data = new Uint8Array(100);
    data[11] = data[12] = data[21] = data[22] = 1;
    const c = maskCentroid(recenter({ width: 10, height: 10, data }))!;
    expect(c.x).toBe(5);
    expect(c.y).toBe(5);
  });
});

describe('buildHandModel', () => {
  it('builds a box turned in the hand, at its size, from the photos alone', () => {
    const o: Vec3 = [0, -0.01, 0.45];
    const tilt = expRot([deg(-8), 0, 0]); // the phone looks slightly down at the hand
    const shots: HandShot[] = [];
    for (let k = 0; k < 22; k++) shots.push(shot(0, mul(tilt, expRot([0, deg(16.4 * k), 0])), o));
    const side = expRot([0, 0, deg(90)]);
    for (let k = 0; k < 12; k++) shots.push(shot(1, mul(tilt, mul(expRot([0, deg(30 * k), 0]), side)), o));
    const flipped = expRot([deg(180), 0, 0]);
    for (let k = 0; k < 12; k++) shots.push(shot(2, mul(tilt, mul(expRot([0, deg(30 * k), 0]), flipped)), o));

    const spin: number[] = [];
    const { result } = buildHandModel(
      {
        roomId: 'o1',
        roomName: 'Box',
        floor: '',
        measures: [{ key: 'objectLength', valueCm: 12 }],
        photos: shots.length,
      },
      shots,
      { generator: 'test', engineVersion: 'test', onProgress: (step, f) => step === 'spin' && spin.push(f) },
    );
    expect(result.dimensions.length).toEqual({ valueCm: 12, status: 'MEASURED' });
    expect(result.stats.registered).toBeGreaterThanOrEqual(30);
    // A shape from outlines is a little fat; within 20 % of the truth.
    expect(Math.abs(result.dimensions.height.valueCm! - 10)).toBeLessThanOrEqual(2);
    expect(Math.abs(result.dimensions.width.valueCm! - 8)).toBeLessThanOrEqual(1.6);
    // The user sees the slow step move forward, never back.
    expect(spin.length).toBeGreaterThan(20);
    expect(spin.every((f, i) => i === 0 || f >= spin[i - 1])).toBe(true);
    expect(spin.at(-1)).toBe(1);
  }, 120_000);
});

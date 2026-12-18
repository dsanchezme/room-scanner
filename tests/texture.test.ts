import { describe, expect, it } from 'vitest';
import type { GreyImage } from '../src/features';
import type { Mask, Vec3 } from '../src/hull';
import { objectDetails, textureVerdict, MIN_DETAILS, TEXTURE_PHOTOS } from '../src/texture';
import { apply, expRot, mul, transpose, type Rot } from '../src/turntable';

const deg = (d: number) => (d * Math.PI) / 180;
const W = 360;
const H = 480;
const FOCAL = Math.max(W, H) / 2 / Math.tan(deg(33));
/** A 12 × 10 × 8 cm box held 35 cm from the phone. */
const HALF: Vec3 = [0.06, 0.05, 0.04];
const AT: Vec3 = [0, 0, 0.35];

/** Blotchy blocks of about 1 cm, like a printed package. */
function printed(p: Vec3): number {
  const cell = p.map((v) => Math.floor(v * 90));
  const h = Math.sin(cell[0] * 12.9898 + cell[1] * 78.233 + cell[2] * 37.719) * 43758.5453;
  return 40 + 180 * (h - Math.floor(h));
}

/** Renders the box turned by `q`; `surface` gives the grey level at a point and the face's axis. */
function render(q: Rot, surface: (p: Vec3, axis: number) => number): { grey: GreyImage; mask: Mask } {
  const qt = transpose(q);
  const origin = apply(qt, [-AT[0], -AT[1], -AT[2]]);
  const data = new Float32Array(W * H).fill(120);
  const mask = new Uint8Array(W * H);
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 6; // sensor noise, ±3 levels
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const d = apply(qt, [(px + 0.5 - W / 2) / FOCAL, -(py + 0.5 - H / 2) / FOCAL, 1]);
      let near = -Infinity;
      let far = Infinity;
      let axis = 0;
      for (let k = 0; k < 3; k++) {
        if (Math.abs(d[k]) < 1e-12) continue;
        const t1 = (-HALF[k] - origin[k]) / d[k];
        const t2 = (HALF[k] - origin[k]) / d[k];
        if (Math.min(t1, t2) > near) {
          near = Math.min(t1, t2);
          axis = k;
        }
        far = Math.min(far, Math.max(t1, t2));
      }
      data[py * W + px] += noise();
      if (near > far || far < 0) continue;
      const p: Vec3 = [origin[0] + d[0] * near, origin[1] + d[1] * near, origin[2] + d[2] * near];
      data[py * W + px] = surface(p, axis) + noise();
      mask[py * W + px] = 1;
    }
  }
  return { grey: { width: W, height: H, data }, mask: { width: W, height: H, data: mask } };
}

const shade = [0.9, 1, 0.75];
const plain = (_: Vec3, axis: number) => 210 * shade[axis];
const detailed = (p: Vec3, axis: number) => printed(p) * shade[axis];
const views = [0, 25, 50].map((turn) => mul(expRot([0, deg(turn), 0]), expRot([deg(-20), 0, 0])));

describe('objectDetails', () => {
  it('finds many details on a printed package and almost none on a plain block', () => {
    for (const q of views) {
      const a = render(q, detailed);
      const b = render(q, plain);
      expect(objectDetails(a.grey, a.mask)).toBeGreaterThan(MIN_DETAILS * 2);
      expect(objectDetails(b.grey, b.mask)).toBeLessThan(MIN_DETAILS / 2);
    }
  });
});

describe('textureVerdict', () => {
  it('waits for enough photos, then goes by most of them', () => {
    expect(textureVerdict([])).toBeNull();
    expect(textureVerdict(Array(TEXTURE_PHOTOS - 1).fill(0))).toBeNull();
    expect(textureVerdict([3, 5, 200])).toBe('plain');
    expect(textureVerdict([3, 120, 200])).toBe('detailed');
  });
});

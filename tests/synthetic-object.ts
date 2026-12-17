import { cameraAxes, type HullView, type Mask, type Vec3 } from '../src/hull';

/**
 * A made-up object photographed with the orbit pattern, for the phone-processing tests: boxes
 * (a small table by default) rendered as outlines and colors from cameras walking around it,
 * like the capture does. Coordinates as in `hull.ts` (X east, Y up, Z south), in meters.
 */

export interface Box {
  min: Vec3;
  max: Vec3;
  color: [number, number, number];
}

/** A 120 × 60 cm table, 75 cm high: a 4 cm top on four 5 cm legs, standing on y = 0. */
export const TABLE: Box[] = [
  { min: [-0.6, 0.71, -0.3], max: [0.6, 0.75, 0.3], color: [150, 90, 40] },
  ...[
    [-0.55, -0.25],
    [0.5, -0.25],
    [-0.55, 0.2],
    [0.5, 0.2],
  ].map(([x, z]): Box => ({ min: [x, 0, z], max: [x + 0.05, 0.71, z + 0.05], color: [60, 60, 60] })),
];

/** Where the user aims: the middle of the table. */
export const TABLE_CENTER: Vec3 = [0, 0.375, 0];

const RINGS = [
  { pitchDeg: -30, slots: 24, radius: 1.8 },
  { pitchDeg: -60, slots: 12, radius: 1.5 },
  { pitchDeg: -5, slots: 12, radius: 2.0 },
];

export interface RenderOptions {
  boxes?: Box[];
  center?: Vec3;
  width?: number;
  height?: number;
  fovDeg?: number;
  /** Compass error of each photo, degrees: deterministic pseudo-noise in ±headingNoiseDeg. */
  headingNoiseDeg?: number;
}

function hitBox(o: Vec3, d: Vec3, b: Box): number {
  let t0 = 0;
  let t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-12) {
      if (o[a] < b.min[a] || o[a] > b.max[a]) return Infinity;
      continue;
    }
    let ta = (b.min[a] - o[a]) / d[a];
    let tb = (b.max[a] - o[a]) / d[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return Infinity;
  }
  return t0;
}

export interface SyntheticView extends HullView {
  image: { width: number; height: number; data: Uint8ClampedArray };
}

/** Renders the orbit capture: masks (1 = object) and RGBA images over a grey background. */
export function renderOrbit(options: RenderOptions = {}): SyntheticView[] {
  const boxes = options.boxes ?? TABLE;
  const center = options.center ?? TABLE_CENTER;
  const width = options.width ?? 60;
  const height = options.height ?? 80;
  const fov = ((options.fovDeg ?? 68) * Math.PI) / 180;
  const focal = Math.max(width, height) / 2 / Math.tan(fov / 2);
  const noise = options.headingNoiseDeg ?? 0;
  const views: SyntheticView[] = [];
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  RINGS.forEach((ring, ringIndex) => {
    for (let s = 0; s < ring.slots; s++) {
      const heading = (s * 360) / ring.slots + ringIndex * 5;
      const { forward, right, up } = cameraAxes(heading, ring.pitchDeg);
      const eye: Vec3 = [
        center[0] - forward[0] * ring.radius,
        center[1] - forward[1] * ring.radius,
        center[2] - forward[2] * ring.radius,
      ];
      const mask: Mask = { width, height, data: new Uint8Array(width * height) };
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const a = (x + 0.5 - width / 2) / focal;
          const b = -(y + 0.5 - height / 2) / focal;
          const d: Vec3 = [
            forward[0] + a * right[0] + b * up[0],
            forward[1] + a * right[1] + b * up[1],
            forward[2] + a * right[2] + b * up[2],
          ];
          let best = Infinity;
          let color: [number, number, number] = [128, 128, 128];
          for (const box of boxes) {
            const t = hitBox(eye, d, box);
            if (t < best) [best, color] = [t, box.color];
          }
          const i = y * width + x;
          if (best < Infinity) mask.data[i] = 1;
          data.set([...color, 255], i * 4);
        }
      }
      views.push({
        headingDeg: heading + random() * noise,
        pitchDeg: ring.pitchDeg,
        ring: ringIndex,
        mask,
        image: { width, height, data },
      });
    }
  });
  return views;
}

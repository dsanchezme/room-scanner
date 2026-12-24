// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CameraPose } from '../src/colmap';
import { mulMatVec, type Vec3 } from '../src/math';
import { analyze, wallAngle } from '../src/analysis';
import { findRoomPlanes, findWalls, wallDirection } from '../../src/room-planes';
import { random, syntheticRoom, TILTED } from './helpers';

/**
 * A 4.2 × 3.1 × 2.5 m room sampled as a real dense cloud would be: walls with 1 cm of noise, a
 * sparse ceiling, a wardrobe against a wall, a sofa, and many points seen through a door and a
 * window, far outside the walls. Axis-aligned, meters, floor at 0, centered.
 */
function clutteredRoom(options: { missingWall?: boolean; stray?: number } = {}): Float32Array {
  const rnd = random(11);
  const u = (a: number, b: number) => a + (b - a) * rnd();
  const noise = () => (rnd() + rnd() + rnd() - 1.5) * 0.02; // about 1 cm
  const [L, W, H] = [4.2, 3.1, 2.5];
  const pts: number[] = [];
  const add = (n: number, at: () => Vec3) => {
    for (let i = 0; i < n; i++) pts.push(...at());
  };
  add(6000, () => [u(-L / 2, L / 2), noise(), u(-W / 2, W / 2)]); // floor
  add(800, () => [u(-L / 2, L / 2), H + noise(), u(-W / 2, W / 2)]); // ceiling, barely photographed
  add(4000, () => [u(-L / 2, L / 2), u(0, H), -W / 2 + noise()]);
  add(4000, () => [u(-L / 2, L / 2), u(0, H), W / 2 + noise()]);
  add(3000, () => [-L / 2 + noise(), u(0, H), u(-W / 2, W / 2)]);
  if (!options.missingWall) add(3000, () => [L / 2 + noise(), u(0, H), u(-W / 2, W / 2)]);
  add(1500, () => [u(-1.9, -0.9), u(0, 2.1), -W / 2 + 0.6 + noise()]); // wardrobe front
  add(1200, () => [u(0, 1.8), u(0, 0.85), 0.4 + noise()]); // sofa back
  // Seen through a door (beyond +X) and a window (beyond −Z): stairs, the street.
  const stray = options.stray ?? 2500;
  add(stray, () => [L / 2 + u(0.2, 4), u(0, 2), u(-0.4, 0.5)]);
  add(stray, () => [u(-1, 1), u(0.9, 2.2), -W / 2 - u(0.3, 6)]);
  return Float32Array.from(pts);
}

describe('findWalls', () => {
  it('finds the outermost peak on each side, not stray points or furniture', () => {
    const values = [
      ...Array.from({ length: 400 }, (_, i) => -2 + (i % 5) * 0.002), // wall at −2
      ...Array.from({ length: 400 }, (_, i) => 1.5 - (i % 5) * 0.002), // wall at 1.5
      ...Array.from({ length: 200 }, (_, i) => 0.3 + (i % 3) * 0.001), // furniture inside
      ...Array.from({ length: 60 }, (_, i) => 1.6 + i * 0.05), // seen through a door
      ...Array.from({ length: 300 }, (_, i) => -2 + (i / 300) * 3.5), // the other walls, spread out
    ];
    const { low, high } = findWalls(values);
    expect(low!.position).toBeCloseTo(-1.996, 2);
    expect(high!.position).toBeCloseTo(1.496, 2);
    expect(low!.rms).toBeLessThan(0.01);
  });

  it('finds nothing in too few points or a flat spread', () => {
    expect(findWalls([1, 2, 3])).toEqual({ low: null, high: null });
    expect(findWalls(Array.from({ length: 3000 }, (_, i) => i / 3000))).toEqual({ low: null, high: null });
  });
});

describe('wallDirection', () => {
  /** The cluttered room turned `deg` about Y. */
  const turned = (deg: number) => {
    const raw = clutteredRoom();
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i += 3) {
      out[i] = c * raw[i] + s * raw[i + 2];
      out[i + 1] = raw[i + 1];
      out[i + 2] = -s * raw[i] + c * raw[i + 2];
    }
    return out;
  };
  /** Angle between two wall directions, modulo a quarter turn, degrees. */
  const off = (a: number, b: number) => {
    const d = Math.abs(((a - b) * 180) / Math.PI) % 90;
    return Math.min(d, 90 - d);
  };

  it('lines the walls up within a few tenths of a degree, despite stray points', () => {
    for (const deg of [0, 17, 52, 81]) {
      const rad = (deg * Math.PI) / 180;
      expect(off(wallDirection(turned(deg)), -rad)).toBeLessThan(0.3); // turning back by −deg lines them up
    }
  });

  it('beats the smallest bounding box, which stray points tilt', () => {
    const rad = (33 * Math.PI) / 180;
    expect(off(wallDirection(turned(33)), -rad)).toBeLessThan(off(wallAngle(turned(33)), -rad));
  });
});

describe('findRoomPlanes', () => {
  it('measures wall to wall, floor to ceiling, within 2 cm despite clutter and stray points', () => {
    const planes = findRoomPlanes(clutteredRoom());
    expect(planes.x.high!.position - planes.x.low!.position).toBeCloseTo(4.2, 1);
    expect(Math.abs(planes.x.high!.position - planes.x.low!.position - 4.2)).toBeLessThan(0.02);
    expect(Math.abs(planes.z.high!.position - planes.z.low!.position - 3.1)).toBeLessThan(0.02);
    expect(Math.abs(planes.ceiling!.position - planes.floor!.position - 2.5)).toBeLessThan(0.02);
    expect(planes.x.low!.rms).toBeLessThan(0.02);
  });

  it('leaves out a wall that was not photographed', () => {
    const planes = findRoomPlanes(clutteredRoom({ missingWall: true, stray: 0 }));
    expect(planes.x.low).not.toBeNull();
    expect(planes.x.high).toBeNull();
  });
});

describe('analyze a room between its walls', () => {
  /** Upright cameras in the middle of the room, all round. */
  const cameras = (move: (p: Vec3) => Vec3, rotate: (p: Vec3) => Vec3): CameraPose[] =>
    Array.from({ length: 24 }, (_, c) => {
      const yaw = (c / 24) * Math.PI * 2;
      const pitch = ((c % 3) - 1) * 0.5;
      const forward: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
      const right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
      const down: Vec3 = [
        right[1] * forward[2] - right[2] * forward[1],
        right[2] * forward[0] - right[0] * forward[2],
        right[0] * forward[1] - right[1] * forward[0],
      ];
      return {
        imageId: c + 1,
        cameraId: 1,
        name: `${c + 1}.jpg`,
        center: move([0.3 * Math.cos(yaw), 1.4, 0.3 * Math.sin(yaw)]),
        right: rotate(right),
        down: rotate(down),
        forward: rotate(forward),
      };
    });

  /** The cluttered room moved to an arbitrary frame and scale, like a reconstruction. */
  function reconstruction(k: number, extra: { missingWall?: boolean } = {}) {
    const raw = clutteredRoom(extra);
    const offset: Vec3 = [3, -1, 7];
    const rotate = (p: Vec3) => mulMatVec(TILTED, p);
    const move = (p: Vec3): Vec3 => rotate(p).map((v, i) => v * k + offset[i]) as Vec3;
    const points = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i += 3) points.set(move([raw[i], raw[i + 1], raw[i + 2]]), i);
    return { points, cameras: cameras(move, rotate) };
  }

  it('gives length and width within 2 cm from one taped height, whatever the frame and scale', () => {
    for (const k of [0.37, 1, 2.9]) {
      const { points, cameras: cams } = reconstruction(k);
      const result = analyze({ points, cameras: cams, kind: 'room', measures: [{ key: 'height', valueCm: 250 }] });
      expect(Math.abs(result.dimensions.length.valueCm! - 420)).toBeLessThan(2);
      expect(Math.abs(result.dimensions.width.valueCm! - 310)).toBeLessThan(2);
      expect(result.dimensions.length.status).toBe('ESTIMATED');
      expect(result.warnings).not.toContain('wallsNotFound');
      expect(result.planeFit!.planes).toBe(6);
      expect(result.planeFit!.rmsCm).toBeLessThan(1.5);
    }
  });

  it('takes the scale from AR tracking when given, with tape values only checking it', () => {
    const k = 0.6;
    const { points, cameras: cams } = reconstruction(k);
    const reference = { key: 'arTracking', factor: 1 / k };
    const alone = analyze({ points, cameras: cams, kind: 'room', measures: [], reference });
    expect(alone.scale.sources).toEqual(['arTracking']);
    expect(Math.abs(alone.dimensions.length.valueCm! - 420)).toBeLessThan(2);
    expect(Math.abs(alone.dimensions.height.valueCm! - 250)).toBeLessThan(2);
    expect(alone.dimensions.height.status).toBe('ESTIMATED');
    const wrongTape = analyze({
      points,
      cameras: cams,
      kind: 'room',
      measures: [{ key: 'height', valueCm: 300 }],
      reference,
    });
    expect(wrongTape.scale.factor).toBeCloseTo(1 / k, 9);
    expect(wrongTape.warnings).toContain('scaleDisagrees');
  });

  it('warns when a wall is missing, and still measures the rest', () => {
    const { points, cameras: cams } = reconstruction(1, { missingWall: true });
    const result = analyze({ points, cameras: cams, kind: 'room', measures: [{ key: 'height', valueCm: 250 }] });
    expect(result.warnings).toContain('wallsNotFound');
    expect(Math.abs(result.dimensions.width.valueCm! - 310)).toBeLessThan(2);
  });

  it('leaves other kinds of space to the spread of the points', () => {
    const { points, cameras: cams } = syntheticRoom({ length: 4, width: 3, height: 2.5 });
    const result = analyze({ points, cameras: cams, kind: 'outdoor', measures: [{ key: 'length', valueCm: 400 }] });
    expect(result.planeFit).toBeNull();
    expect(result.warnings).not.toContain('wallsNotFound');
  });
});

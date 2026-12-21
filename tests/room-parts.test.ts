import { unzlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { arCamera, type ArPlace } from '../src/ar';
import type { Feature } from '../src/features';
import { readGlb } from '../src/glb';
import { texturedGlb } from '../src/glb-textured';
import type { Vec3 } from '../src/hull';
import { finishRows, layoutRows, planSegments } from '../src/layout-list';
import { parseModelResult } from '../src/model-format';
import { decodeMaskPng, encodeRgbPng, PngError } from '../src/png';
import {
  findLayout,
  fromModel,
  histogramPeaks,
  outlineSupport,
  polygonArea,
  RoomLayoutError,
  toModel,
  traceOutline,
  wallAngle,
} from '../src/room-layout';
import {
  flatGeometry,
  heightOver,
  panelGeometry,
  triangulatePolygon,
  wallGeometry,
  type PartGeometry,
} from '../src/room-mesh';
import { findOpenings, throughPatches, wallEvidence, type WallEvidence } from '../src/room-openings';
import { crossRays, mergeCloud, pixelRay, triangulatePair, type RoomCloud } from '../src/room-points';
import { insidePolygon, segmentsCross, wallFrame, type SurfaceImage } from '../src/room-texture';
import {
  compactHit,
  hitFromMatrix,
  HitCollector,
  MAX_HITS_PER_PHOTO,
  readHits,
  surfaceGridPoints,
  surfaceGridRays,
} from '../src/surface';
import { placeAt, random, toSession } from './synthetic-room';

describe('encodeRgbPng', () => {
  it('writes an RGB PNG that reads back', () => {
    const [w, h] = [7, 5];
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) rgba.set(i % 3 === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4);
    const mask = decodeMaskPng(encodeRgbPng(w, h, rgba));
    expect(mask.width).toBe(w);
    expect(Array.from(mask.data)).toEqual(Array.from({ length: w * h }, (_, i) => (i % 3 === 0 ? 1 : 0)));
  });

  it('keeps every color exactly (Paeth filter undone)', () => {
    const [w, h] = [4, 3];
    const rng = random(3);
    const rgba = Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : Math.floor(rng() * 256)));
    const png = encodeRgbPng(w, h, rgba);
    // Undo the filter by hand from the IDAT chunk.
    const idat = png.subarray(8 + 25 + 8, png.length - 12 - 4);
    const raw = unzlibSync(idat);
    const out = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      expect(raw[y * (w * 3 + 1)]).toBe(4);
      for (let x = 0; x < w * 3; x++) {
        const a = x >= 3 ? out[y * w * 3 + x - 3] : 0;
        const b = y > 0 ? out[(y - 1) * w * 3 + x] : 0;
        const c = x >= 3 && y > 0 ? out[(y - 1) * w * 3 + x - 3] : 0;
        const p = a + b - c;
        const pred =
          Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
            ? a
            : Math.abs(p - b) <= Math.abs(p - c)
              ? b
              : c;
        out[y * w * 3 + x] = (raw[y * (w * 3 + 1) + 1 + x] + pred) & 0xff;
      }
    }
    expect(Array.from(out)).toEqual(Array.from(rgba).filter((_, i) => i % 4 !== 3));
  });

  it('refuses too few pixels', () => {
    expect(() => encodeRgbPng(4, 4, new Uint8Array(10))).toThrow(PngError);
  });
});

describe('surface hits', () => {
  it('spreads the grid over the picture and turns it into camera rays', () => {
    const points = surfaceGridPoints({ columns: 2, rows: 2 });
    expect(points).toEqual([
      { x: 0.25, y: 0.25 },
      { x: 0.75, y: 0.25 },
      { x: 0.25, y: 0.75 },
      { x: 0.75, y: 0.75 },
    ]);
    const place = placeAt([0, 1.5, 0], 0, 0);
    const rays = surfaceGridRays(place.projection);
    expect(rays).toHaveLength(35);
    // All look forward (−Z in camera space); the middle one straight ahead.
    expect(rays.every((r) => r[2] < 0)).toBe(true);
    expect(rays[17][0]).toBeCloseTo(0, 6);
    expect(rays[17][1]).toBeCloseTo(0, 6);
  });

  it('reads a hit pose: position and the normal along its Y axis', () => {
    const m = [1, 0, 0, 0, 0, 0, 2, 0, 0, -1, 0, 0, 0.5, -1.25, 3, 1];
    expect(hitFromMatrix(m)).toEqual({ p: [0.5, -1.25, 3], n: [0, 0, 1] });
    expect(hitFromMatrix([1, 2, 3])).toBeNull();
    expect(hitFromMatrix(new Array(16).fill(0))).toBeNull();
  });

  it('rounds for storage and reads stored hits defensively', () => {
    const hit = compactHit({ p: [0.123456, 1, 2], n: [0.70711, 0.70711, 0], o: [1.000049, 0, 0] });
    expect(hit).toEqual({ p: [0.1235, 1, 2], n: [0.707, 0.707, 0], o: [1, 0, 0] });
    expect(readHits([hit, { p: [1, 2], n: [0, 1, 0] }, null, 'x', { p: [0, 0, 0], n: [0, 1, 0], o: 'bad' }])).toEqual([
      hit,
      { p: [0, 0, 0], n: [0, 1, 0] },
    ]);
    expect(readHits('nothing')).toEqual([]);
  });

  it('collects the hits between photos with their camera, keeping an even sample', () => {
    const collector = new HitCollector();
    const hit = { p: [0, 0, 0] as Vec3, n: [0, 1, 0] as Vec3 };
    collector.add([hit, hit], [1, 2, 3]);
    expect(collector.take()).toEqual([
      { ...hit, o: [1, 2, 3] },
      { ...hit, o: [1, 2, 3] },
    ]);
    expect(collector.take()).toEqual([]);
    for (let k = 0; k < 50; k++) collector.add(new Array(35).fill(hit), [0, 0, k]);
    const kept = collector.take();
    expect(kept).toHaveLength(MAX_HITS_PER_PHOTO);
    // Frames from the whole stretch, not only the first ones.
    expect(Math.max(...kept.map((h) => h.o![2]))).toBeGreaterThan(40);
  });
});

/** Points on the walls of an outline (x z), floor and ceiling between them, seen from `eye`. */
function roomCloud(outline: [number, number][], height: number, eyes: Vec3[], rng = random(5)): RoomCloud {
  const points: number[] = [];
  const normals: number[] = [];
  const origins: number[] = [];
  const add = (p: Vec3, n: Vec3) => {
    points.push(...p);
    normals.push(...n);
    origins.push(...eyes[Math.floor(rng() * eyes.length)]);
  };
  outline.forEach((a, k) => {
    const b = outline[(k + 1) % outline.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const inward: Vec3 = [-(b[1] - a[1]) / len, 0, (b[0] - a[0]) / len];
    for (let i = 0; i < len * 60; i++) {
      const t = rng();
      add(
        [a[0] + t * (b[0] - a[0]), 0.1 + rng() * (height - 0.2), a[1] + t * (b[1] - a[1])],
        rng() < 0.5 ? inward : [0, 0, 0],
      );
    }
  });
  const xs = outline.map((p) => p[0]);
  const zs = outline.map((p) => p[1]);
  for (let i = 0; i < 3000; i++) {
    const x = Math.min(...xs) + rng() * (Math.max(...xs) - Math.min(...xs));
    const z = Math.min(...zs) + rng() * (Math.max(...zs) - Math.min(...zs));
    if (!insidePolygon(x, z, outline)) continue;
    add([x, 0, z], [0, 1, 0]);
    if (rng() < 0.3) add([x, height, z], [0, -1, 0]);
  }
  return {
    points: Float32Array.from(points),
    normals: Float32Array.from(normals),
    origins: Float32Array.from(origins),
  };
}

describe('room layout', () => {
  it('finds histogram peaks', () => {
    const values = [...Array(30).fill(1), ...Array(10).fill(2.5), 4];
    const peaks = histogramPeaks(values, 0.1);
    for (const at of [1, 2.5]) expect(peaks.some((p) => Math.abs(p.at - at) <= 0.1)).toBe(true);
  });

  it('finds the walls direction', () => {
    const turn = (20 * Math.PI) / 180;
    const xs: number[] = [];
    const zs: number[] = [];
    const rng = random(1);
    for (let i = 0; i < 400; i++) {
      // A 4 × 3 rectangle's walls, turned by −20°.
      const side = i % 4;
      const t = rng();
      const [u, v] = side === 0 ? [t * 4, 0] : side === 1 ? [4, t * 3] : side === 2 ? [t * 4, 3] : [0, t * 3];
      xs.push(Math.cos(turn) * u - Math.sin(turn) * v);
      zs.push(Math.sin(turn) * u + Math.cos(turn) * v);
    }
    expect((wallAngle(xs, zs) * 180) / Math.PI).toBeCloseTo(20, 0);
  });

  it('traces the border of cells counter-clockwise, without points on straight runs', () => {
    // An L of three cells in a 2 × 2 lattice.
    const inside = Uint8Array.from([1, 1, 1, 0]);
    const outline = traceOutline(inside, [0, 1, 3], [0, 2, 3]);
    expect(outline).toHaveLength(6);
    expect(polygonArea(outline)).toBeCloseTo(3 * 2 + 1 * 1, 6);
  });

  it('measures how much of an outline points stand on', () => {
    const square: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const onTwoSides = Array.from({ length: 20 }, (_, i): [number, number] => [(i + 0.5) / 20, 0]).concat(
      Array.from({ length: 20 }, (_, i): [number, number] => [1, (i + 0.5) / 20]),
    );
    // Two of four sides (and a corner's worth of the others).
    const share = outlineSupport(square, onTwoSides);
    expect(share).toBeGreaterThanOrEqual(0.5);
    expect(share).toBeLessThan(0.6);
  });

  it('finds an L-shaped room, turned and offset as in an AR session', () => {
    const L: [number, number][] = [
      [0, 0],
      [5, 0],
      [5, 2],
      [2.5, 2],
      [2.5, 4],
      [0, 4],
    ];
    const eyes: Vec3[] = [
      [1, 1.5, 1],
      [4, 1.5, 1],
      [1.2, 1.5, 3],
      [2, 1.5, 1.5],
    ];
    const room = roomCloud(L, 2.6, eyes);
    // Turn by 30° and lower the floor to −1.2, as a session's space would be.
    const turn = (30 * Math.PI) / 180;
    const move = (x: number, y: number, z: number): Vec3 => [
      Math.cos(turn) * x - Math.sin(turn) * z + 0.4,
      y - 1.2,
      Math.sin(turn) * x + Math.cos(turn) * z - 0.7,
    ];
    const moved = (a: Float32Array, direction = false) => {
      const out = new Float32Array(a.length);
      for (let i = 0; i < a.length; i += 3) {
        const p = direction
          ? [
              Math.cos(turn) * a[i] - Math.sin(turn) * a[i + 2],
              a[i + 1],
              Math.sin(turn) * a[i] + Math.cos(turn) * a[i + 2],
            ]
          : move(a[i], a[i + 1], a[i + 2]);
        out.set(p, i);
      }
      return out;
    };
    const cloud = { points: moved(room.points), normals: moved(room.normals, true), origins: moved(room.origins) };
    const layout = findLayout(
      cloud,
      eyes.map((e) => move(...e)),
    );
    expect(layout.floorY).toBeCloseTo(-1.2, 1);
    expect(layout.ceilingY - layout.floorY).toBeCloseTo(2.6, 1);
    expect(layout.outline).toHaveLength(6);
    expect(polygonArea(layout.outline)).toBeCloseTo(5 * 2 + 2.5 * 2, 0);
    const xs = layout.outline.map((p) => p[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(5, 1);
    // A corner of the room lands on a corner of the outline.
    const corner = toModel(layout, move(5, 0, 0));
    expect(corner[1]).toBeCloseTo(0, 1);
    expect(layout.outline.some(([x, z]) => Math.hypot(x - corner[0], z - corner[2]) < 0.05)).toBe(true);
    // And back: the model frame's point is the session's point again.
    const back = fromModel(layout, corner);
    move(5, 0, 0).forEach((v, i) => expect(back[i]).toBeCloseTo(v, 9));
  });

  it('says when there is no floor or no walls', () => {
    const eyes: Vec3[] = [[0, 1.5, 0]];
    const empty = { points: new Float32Array(), normals: new Float32Array(), origins: new Float32Array() };
    expect(() => findLayout(empty, eyes)).toThrow(RoomLayoutError);
    const floorOnly = mergeCloud({ points: [], origins: [] }, [
      {
        from: eyes[0],
        hits: Array.from({ length: 50 }, (_, i) => ({ p: [i * 0.05, 0, 0] as Vec3, n: [0, 1, 0] as Vec3 })),
      },
    ]);
    expect(() => findLayout(floorOnly, eyes)).toThrow(expect.objectContaining({ code: 'wallsNotFound' }));
  });
});

describe('room points', () => {
  it('crosses two rays where they meet', () => {
    const met = crossRays([0, 0, 0], [1, 0, 0], [1, -1, 0], [0, 1, 0])!;
    expect(met.point[0]).toBeCloseTo(1, 6);
    expect(met.point[1]).toBeCloseTo(0, 6);
    expect(met.ta).toBeCloseTo(1, 6);
    expect(crossRays([0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 0])).toBeNull();
  });

  it('triangulates corners matched along the epipolar line', () => {
    const W = 320;
    const H = 240;
    const a: ArPlace = placeAt([0, 1.5, 0], 0, 0);
    const b: ArPlace = placeAt([0.3, 1.5, 0], 0, 0);
    const ca = arCamera(a, W, H);
    const cb = arCamera(b, W, H);
    const rng = random(9);
    const truth: Vec3[] = Array.from({ length: 30 }, () => [rng() * 2 - 1, 1 + rng(), -2 - rng() * 2]);
    const patchOf = (k: number) => {
      const r = random(100 + k);
      const p = Float32Array.from({ length: 121 }, () => r() - 0.5);
      const n = Math.hypot(...p);
      return p.map((v) => v / n);
    };
    const featuresIn = (cam: typeof ca, place: ArPlace) =>
      truth
        .map((p, k): Feature | null => {
          // The scene's points are given in room coordinates; the camera sees them in session space.
          const s = toSession(p);
          void place;
          const d = [s[0] - cam.center[0], s[1] - cam.center[1], s[2] - cam.center[2]];
          const depth = d[0] * cam.forward[0] + d[1] * cam.forward[1] + d[2] * cam.forward[2];
          if (depth <= 0) return null;
          const x = cam.cx + (cam.focal * (d[0] * cam.right[0] + d[1] * cam.right[1] + d[2] * cam.right[2])) / depth;
          const y = cam.cy - (cam.focal * (d[0] * cam.up[0] + d[1] * cam.up[1] + d[2] * cam.up[2])) / depth;
          return { x, y, patch: patchOf(k) };
        })
        .filter((f): f is Feature => !!f);
    const points = triangulatePair({ cam: ca, features: featuresIn(ca, a) }, { cam: cb, features: featuresIn(cb, b) });
    expect(points.length).toBeGreaterThan(20);
    for (const p of points) {
      const nearest = Math.min(...truth.map((t) => Math.hypot(...toSession(t).map((v, i) => v - p[i]))));
      expect(nearest).toBeLessThan(0.01);
    }
    // A ray through the middle of the picture looks straight ahead.
    const ahead = pixelRay(ca, ca.cx, ca.cy);
    expect(ahead.map((v, i) => v - ca.forward[i]).every((v) => Math.abs(v) < 1e-9)).toBe(true);
  });
});

describe('room mesh', () => {
  const wall = { a: [0, 0] as [number, number], b: [4, 0] as [number, number], height: 2.5 };

  it('cuts holes out of a wall and faces the room', () => {
    const g = wallGeometry(wall, [{ offset: 1, width: 1, bottom: 0, top: 2 }]);
    let area = 0;
    for (let k = 0; k < g.indices.length; k += 3) {
      const [a, b, c] = [g.indices[k], g.indices[k + 1], g.indices[k + 2]].map((i) => [
        g.positions[i * 3],
        g.positions[i * 3 + 1],
        g.positions[i * 3 + 2],
      ]);
      const u = b.map((v, i) => v - a[i]);
      const v = c.map((x, i) => x - a[i]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      area += Math.hypot(...n) / 2;
      // The room is on the left of a → b: +Z here.
      expect(n[2]).toBeGreaterThan(0);
    }
    expect(area).toBeCloseTo(4 * 2.5 - 1 * 2, 6);
    expect(wallFrame(wall).inward.map((v) => v + 0)).toEqual([0, 1]);
    expect(Array.from(g.normals.slice(0, 3)).map((v) => v + 0)).toEqual([0, 0, 1]);
  });

  it('fills a hole with a panel set back from the wall, facing the room', () => {
    const g = panelGeometry(wall, { offset: 1, width: 1, bottom: 0, top: 2 }, 0.05);
    const corner = (i: number) =>
      Array.from(g.positions.slice(i * 3, i * 3 + 3)).map((v) => Math.round(v * 1000) / 1000 + 0);
    expect(corner(0)).toEqual([1, 0, -0.05]);
    expect(corner(2)).toEqual([2, 2, -0.05]);
    expect(Array.from(g.normals.slice(0, 3)).map((v) => v + 0)).toEqual([0, 0, 1]);
    expect(g.indices).toHaveLength(6);
    // Clipped to the wall; nothing for a hole outside it.
    expect(panelGeometry(wall, { offset: 3.5, width: 1, bottom: 2, top: 3 }).positions[3]).toBe(4);
    expect(panelGeometry(wall, { offset: 5, width: 1, bottom: 0, top: 2 }).indices).toHaveLength(0);
  });

  /** Total area of a part's triangles, and whether every one faces along `facing` (its normal's sign). */
  const areaOf = (g: PartGeometry, axis: number, sign: number) => {
    let area = 0;
    for (let k = 0; k < g.indices.length; k += 3) {
      const [a, b, c] = [g.indices[k], g.indices[k + 1], g.indices[k + 2]].map((i) => [
        g.positions[i * 3],
        g.positions[i * 3 + 1],
        g.positions[i * 3 + 2],
      ]);
      const u = b.map((v, i) => v - a[i]);
      const v = c.map((x, i) => x - a[i]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      expect(Math.sign(n[axis])).toBe(sign);
      area += Math.hypot(...n) / 2;
    }
    return area;
  };

  it('cuts a wall under a sloping ceiling along its top, holes and all', () => {
    // 4 m long, 2.5 m high at one end and 1.0 m at the other: 7 m², less a 1 × 0.8 m window.
    const sloped = { ...wall, top: [2.5, 1] as [number, number] };
    const plain = wallGeometry(sloped, []);
    expect(areaOf(plain, 2, 1)).toBeCloseTo(7, 6);
    const highest = Math.max(...Array.from(plain.positions).filter((_, i) => i % 3 === 1));
    expect(highest).toBeCloseTo(2.5, 6);
    // Every vertex is under the top line.
    for (let i = 0; i < plain.positions.length; i += 3) {
      expect(plain.positions[i + 1]).toBeLessThanOrEqual(2.5 - (1.5 * plain.positions[i]) / 4 + 1e-6);
    }
    const holed = wallGeometry(sloped, [{ offset: 0.5, width: 1, bottom: 1, top: 1.8 }]);
    expect(areaOf(holed, 2, 1)).toBeCloseTo(7 - 0.8, 6);
    // A hole reaching above the top cuts only what is under it.
    const high = wallGeometry(sloped, [{ offset: 3, width: 1, bottom: 0, top: 2 }]);
    // Under the top from 3 to 4 m: (1.375 + 1) / 2 m², all of it in the hole.
    expect(areaOf(high, 2, 1)).toBeCloseTo(7 - (1.375 + 1) / 2, 6);
  });

  it('cuts a panel at a sloping top', () => {
    const sloped = { ...wall, top: [2.5, 1] as [number, number] };
    const g = panelGeometry(sloped, { offset: 3, width: 1, bottom: 0, top: 2 });
    expect(areaOf(g, 2, 1)).toBeCloseTo((1.375 + 1) / 2, 6);
  });

  /** A semicircle of radius r drawn as `steps` straight pieces: the area it encloses. */
  const drawnHalfDisc = (r: number, steps: number) => 0.5 * r * r * steps * Math.sin(Math.PI / steps);

  it('cuts a round-topped arch along its curve', () => {
    // 1 m wide, springing at 2 m, a semicircle up to 2.5 m: 18 steps of 10°.
    const arch = { offset: 1, width: 1, bottom: 0, top: 2.5, rise: 0.5 };
    const g = wallGeometry(wall, [arch]);
    expect(areaOf(g, 2, 1)).toBeCloseTo(4 * 2.5 - (1 * 2 + drawnHalfDisc(0.5, 18)), 6);
    // Nothing of the wall is left inside the curve: each triangle's middle is outside it.
    for (let k = 0; k < g.indices.length; k += 3) {
      const [s, y] = [0, 1].map(
        (e) => [0, 1, 2].reduce((sum, j) => sum + g.positions[g.indices[k + j] * 3 + e], 0) / 3,
      );
      const inside = s > 1 && s < 2 && (y < 2 || Math.hypot(s - 1.5, y - 2) < 0.49);
      expect(inside).toBe(false);
    }
  });

  it('cuts a segmental arch beside a door, and an arch over the wall top only under it', () => {
    // A segmental arch: 1.2 m wide, rising 0.3 m from 1.9 m; and a plain door elsewhere.
    const segmental = { offset: 0.2, width: 1.2, bottom: 0, top: 2.2, rise: 0.3 };
    const door = { offset: 2.5, width: 0.9, bottom: 0, top: 2 };
    // The circle: radius (0.6² + 0.3²) / 0.6 = 0.75; the segment above its chord, as drawn.
    const radius = 0.75;
    const sweep = 2 * Math.asin(0.6 / radius);
    const steps = Math.ceil(sweep / ((10 * Math.PI) / 180));
    const segment = 0.5 * radius * radius * steps * Math.sin(sweep / steps) - 0.5 * 1.2 * (radius - 0.3);
    const g = wallGeometry(wall, [segmental, door]);
    expect(areaOf(g, 2, 1)).toBeCloseTo(10 - (1.2 * 1.9 + segment) - 0.9 * 2, 6);
    // A round top above a low wall: only the part under the wall's top is cut.
    const low = { ...wall, height: 2.2 };
    const g2 = wallGeometry(low, [{ offset: 1, width: 1, bottom: 0, top: 2.5, rise: 0.5 }]);
    // The hole under 2.2 m: 2 m² up to the springing line, and a strip of the curve just under 0.2 m².
    expect(areaOf(g2, 2, 1)).toBeGreaterThan(4 * 2.2 - 2.2);
    expect(areaOf(g2, 2, 1)).toBeLessThan(4 * 2.2 - 2.15);
  });

  it('slopes a ceiling between its corners, facing down', () => {
    const square: [number, number][] = [
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ];
    const heights = [2.5, 2.5, 1, 1];
    const box = { x0: 0, z0: 0, sizeX: 4, sizeZ: 3 };
    const g = flatGeometry(square, heights, 'down', box);
    expect(Array.from(g.positions.slice(6, 9))).toEqual([4, 1, 3]);
    // A plane rising 1.5 m over 3 m: sqrt(3² + 1.5²) × 4 m.
    expect(areaOf(g, 1, -1)).toBeCloseTo(Math.hypot(3, 1.5) * 4, 5);
    const n = Array.from(g.normals.slice(0, 3));
    expect(n[1]).toBeLessThan(-0.85);
    // It comes down towards +Z, so it faces the open side, towards −Z.
    expect(n[2]).toBeCloseTo(-1 / Math.hypot(2, 1), 5);
    // The floor still faces up.
    expect(Array.from(flatGeometry(square, 0, 'up', box).normals.slice(0, 3)).map((v) => v + 0)).toEqual([0, 1, 0]);
    // Anywhere over it, the height of the sloping plane; either way round.
    for (const outline of [square, [...square].reverse()]) {
      const at = heightOver(outline, outline === square ? heights : [...heights].reverse());
      expect(at(2, 1.5)).toBeCloseTo(1.75, 6);
      expect(at(1, 0.6)).toBeCloseTo(2.2, 6);
    }
  });

  it('triangulates an L and faces the floor up, the ceiling down', () => {
    const L: [number, number][] = [
      [0, 0],
      [3, 0],
      [3, 1],
      [1, 1],
      [1, 2],
      [0, 2],
    ];
    expect(triangulatePolygon(L)).toHaveLength(4 * 3);
    const box = { x0: 0, z0: 0, sizeX: 3, sizeZ: 2 };
    for (const facing of ['up', 'down'] as const) {
      const g = flatGeometry(L, 0, facing, box);
      const [a, b, c] = [g.indices[0], g.indices[1], g.indices[2]].map((i) => [
        g.positions[i * 3],
        g.positions[i * 3 + 1],
        g.positions[i * 3 + 2],
      ]);
      const u = b.map((v, i) => v - a[i]);
      const v = c.map((x, i) => x - a[i]);
      const ny = u[2] * v[0] - u[0] * v[2];
      expect(Math.sign(ny)).toBe(facing === 'up' ? 1 : -1);
    }
    expect(Array.from(flatGeometry(L, 0, 'up', box).uvs.slice(2, 4))).toEqual([1, 0]);
  });

  it('crosses segments and finds points inside polygons', () => {
    expect(segmentsCross([0, 0], [2, 2], [0, 2], [2, 0])).toBe(true);
    expect(segmentsCross([0, 0], [1, 1], [1, 1], [2, 0])).toBe(false);
    expect(
      insidePolygon(0.5, 0.5, [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]),
    ).toBe(true);
    expect(
      insidePolygon(1.5, 0.5, [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]),
    ).toBe(false);
  });
});

describe('texturedGlb', () => {
  it('writes each part with its own picture', () => {
    const g = flatGeometry(
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      0,
      'up',
      { x0: 0, z0: 0, sizeX: 1, sizeZ: 1 },
    );
    const png = encodeRgbPng(2, 2, new Uint8Array(16).fill(200));
    const glb = texturedGlb(
      [
        { name: 'floor', ...g, png },
        { name: 'ceiling', ...g, png },
      ],
      { name: 'room', generator: 'test', extras: { roomScanner: { app: 'room-scanner', roomId: 'r' } } },
    );
    const { json, bin } = readGlb(glb);
    expect(json.images).toHaveLength(2);
    expect(json.materials).toHaveLength(2);
    expect(json.extensionsUsed).toEqual(['KHR_materials_unlit']);
    const views = json.bufferViews as { byteOffset: number; byteLength: number }[];
    const image = (json.images as { bufferView: number; mimeType: string }[])[0];
    expect(image.mimeType).toBe('image/png');
    const view = views[image.bufferView];
    expect(Array.from(bin!.subarray(view.byteOffset, view.byteOffset + 4))).toEqual([137, 80, 78, 71]);
    expect(() => texturedGlb([], { name: 'x', generator: 'x', extras: {} })).toThrow();
  });

  it('blends a see-through part, drawn from both sides', () => {
    const g = flatGeometry(
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
      2.4,
      'down',
      { x0: 0, z0: 0, sizeX: 1, sizeZ: 1 },
    );
    const png = encodeRgbPng(2, 2, new Uint8Array(16).fill(230));
    const { json } = readGlb(
      texturedGlb(
        [
          { name: 'floor', ...g, png },
          { name: 'ceiling', ...g, png, opacity: 0.3 },
        ],
        { name: 'room', generator: 'test', extras: {} },
      ),
    );
    const [floor, roof] = json.materials as Record<string, unknown>[];
    expect(floor.alphaMode).toBeUndefined();
    expect(roof).toMatchObject({
      alphaMode: 'BLEND',
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.3] },
    });
  });
});

describe('findOpenings', () => {
  /** A 4 × 2.5 m wall picture of noisy beige with one rectangle painted dark, and evidence. */
  function wallWith(rect: { s0: number; s1: number; y0: number; y1: number }, color: [number, number, number]) {
    const texel = 0.02;
    const [w, h] = [200, 125];
    const rng = random(4);
    const data = new Uint8ClampedArray(w * h * 4);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const s = (i + 0.5) * texel;
        const y = 2.5 - (j + 0.5) * texel;
        const inRect = s > rect.s0 && s < rect.s1 && y > rect.y0 && y < rect.y1;
        const base = inRect ? color : [200, 185, 160];
        const k = (rng() - 0.5) * 20;
        data.set([base[0] + k, base[1] + k, base[2] + k, 255], (j * w + i) * 4);
      }
    }
    const image: SurfaceImage = { width: w, height: h, data, texel, seen: 1 };
    return image;
  }
  const wall = { a: [0, 0] as [number, number], b: [4, 0] as [number, number], height: 2.5 };
  const evidence = (through: { s0: number; s1: number; y0: number; y1: number } | null): WallEvidence => {
    const [ns, ny] = [80, 50];
    const e: WallEvidence = {
      cell: 0.05,
      ns,
      ny,
      solid: new Float32Array(ns * ny),
      through: new Float32Array(ns * ny),
      front: new Float32Array(ns * ny),
    };
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < ns; i++) {
        const [s, y] = [(i + 0.5) * 0.05, (j + 0.5) * 0.05];
        const inside = through && s > through.s0 && s < through.s1 && y > through.y0 && y < through.y1;
        if (inside) e.through[j * ns + i] = 3;
        else if ((i + j) % 3 === 0) e.solid[j * ns + i] = 1;
      }
    }
    return e;
  };

  it('finds a window seen through, with its size and place', () => {
    const win = { s0: 1.5, s1: 2.7, y0: 0.9, y1: 2.0 };
    const [found] = findOpenings(wall, wallWith(win, [230, 240, 250]), evidence(win));
    expect(found.kind).toBe('window');
    expect(found.offset).toBeCloseTo(1.5, 1);
    expect(found.width).toBeCloseTo(1.2, 1);
    expect(found.bottom).toBeCloseTo(0.9, 1);
    expect(found.height).toBeCloseTo(1.1, 1);
  });

  it('finds a closed door from its leaf, and not a picture on the wall', () => {
    const door = { s0: 0.5, s1: 1.4, y0: 0, y1: 2.05 };
    const found = findOpenings(wall, wallWith(door, [110, 70, 45]), evidence(null));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'door', bottom: 0 });
    expect(found[0].width).toBeCloseTo(0.9, 1);
    expect(found[0].height).toBeCloseTo(2.05, 1);
    const picture = { s0: 2, s1: 2.8, y0: 1.2, y1: 1.8 };
    expect(findOpenings(wall, wallWith(picture, [60, 70, 120]), evidence(null))).toEqual([]);
  });

  it('counts points on, beyond and in front of a wall', () => {
    // A camera in the room (z > 0) sees a point beyond the wall (z < 0) through it at s = 1, y = 1.
    const points = Float32Array.from([1, 1, -1, 2, 1.21, 0.01, 3, 0.51, 0.5]);
    const origins = Float32Array.from([1, 1, 1, 2, 1, 1, 3, 1, 1]);
    const e = wallEvidence(wall, points, origins);
    const cell = (s: number, y: number) => Math.floor(y / 0.05) * e.ns + Math.floor(s / 0.05);
    expect(e.through[cell(1, 1)]).toBe(1);
    expect(e.solid[cell(2, 1.21)]).toBe(1);
    expect(e.front[cell(3, 0.51)]).toBe(1);
    e.through.fill(0);
    for (let i = 10; i < 14; i++) e.through[cell(i * 0.05, 1)] = 1;
    expect(throughPatches(e)).toEqual([{ s0: 0.5, s1: expect.closeTo(0.7, 6), y0: 1, y1: 1.05 }]);
  });
});

describe('layout list and stored layouts', () => {
  const result = parseModelResult({
    app: 'room-scanner',
    roomId: 'r',
    walls: [
      { id: 'w1', a: [0, 0], b: [4, 0], height: 2.5, length: { valueCm: 400, status: 'ESTIMATED' } },
      { id: 'w2', a: [4, 0], b: [4, 3], height: 2.5, length: { valueCm: 300, status: 'ESTIMATED' } },
      { a: [1], b: [2, 2], height: 2 },
    ],
    openings: [
      {
        kind: 'window',
        wallId: 'w2',
        offset: 1,
        bottom: 0.9,
        width: { valueCm: 120, status: 'ESTIMATED' },
        height: { valueCm: 110, status: 'ESTIMATED' },
        confidence: 0.4,
      },
      {
        kind: 'door',
        wallId: 'w1',
        offset: 0.5,
        bottom: 0,
        width: { valueCm: 90, status: 'ESTIMATED' },
        height: { valueCm: 205, status: 'ESTIMATED' },
        confidence: 2,
      },
      { kind: 'door', wallId: 'missing', offset: 0, bottom: 0 },
      { kind: 'skylight', wallId: 'w1', offset: 0, bottom: 0 },
    ],
  })!;

  it('reads walls and openings, dropping malformed ones', () => {
    expect(result.walls.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(result.openings).toHaveLength(2);
    expect(result.openings[1].confidence).toBe(1);
    expect(result.openings[0].id).toBe('opening-1');
  });

  it('lists walls, then doors and windows with their wall and height', () => {
    expect(layoutRows(result)).toEqual([
      { kind: 'wall', n: 1, lengthCm: 400, status: 'ESTIMATED' },
      { kind: 'wall', n: 2, lengthCm: 300, status: 'ESTIMATED' },
      {
        kind: 'door',
        n: 1,
        wall: 1,
        widthCm: 90,
        heightCm: 205,
        bottomCm: null,
        round: false,
        status: 'ESTIMATED',
        unsure: false,
      },
      {
        kind: 'window',
        n: 1,
        wall: 2,
        widthCm: 120,
        heightCm: 110,
        bottomCm: 90,
        round: false,
        status: 'ESTIMATED',
        unsure: true,
      },
    ]);
  });

  it('reads arches with a round top, and lists them after doors with a dashed plan line', () => {
    const size = (valueCm: number) => ({ valueCm, status: 'ESTIMATED' });
    const withArches = parseModelResult({
      app: 'room-scanner',
      roomId: 'r',
      walls: [{ id: 'w1', a: [0, 0], b: [4, 0], height: 2.5, length: size(400) }],
      openings: [
        { kind: 'window', wallId: 'w1', offset: 3, bottom: 1, width: size(60), height: size(80), confidence: 1 },
        // Round, flat, and round without a rise (read as flat); a round window is not a thing.
        {
          kind: 'arch',
          wallId: 'w1',
          offset: 0.5,
          bottom: 0,
          width: size(100),
          height: size(250),
          top: 'round',
          rise: size(50),
          confidence: 1,
        },
        { kind: 'arch', wallId: 'w1', offset: 2, bottom: 0, width: size(30), height: size(200), confidence: 1 },
        { kind: 'arch', wallId: 'w1', offset: 2.5, bottom: 0, width: size(30), height: size(200), top: 'round' },
        { kind: 'door', wallId: 'w1', offset: 1.6, bottom: 0, width: size(30), height: size(200), top: 'round' },
      ],
    })!;
    expect(withArches.openings.map((o) => [o.kind, o.top ?? 'flat'])).toEqual([
      ['window', 'flat'],
      ['arch', 'round'],
      ['arch', 'flat'],
      ['arch', 'flat'],
      ['door', 'flat'],
    ]);
    expect(withArches.openings[1].rise).toEqual(size(50));
    const rows = layoutRows(withArches);
    expect(rows.flatMap((r) => (r.kind === 'wall' ? [] : [`${r.kind} ${r.n} ${r.round}`]))).toEqual([
      'door 1 false',
      'arch 1 true',
      'arch 2 false',
      'arch 3 false',
      'window 1 false',
    ]);
    // The round arch (0.5–1.5 m) is dashes of 15 cm every 25 cm, the last one cut at its end.
    const dashes = planSegments(withArches).filter((s) => s.kind === 'arch' && s.a[0] < 1.5);
    expect(dashes).toHaveLength(4);
    expect(dashes[0].a[0]).toBeCloseTo(0.5, 9);
    expect(dashes[0].b[0]).toBeCloseTo(0.65, 9);
    expect(dashes[3].a[0]).toBeCloseTo(1.25, 9);
    expect(dashes[3].b[0]).toBeCloseTo(1.4, 9);
  });

  it('splits walls into plan pieces around their doors and windows', () => {
    const near = (x: number) => Math.round(x * 100) / 100;
    const pieces = planSegments(result).map((s) => ({ kind: s.kind, a: s.a.map(near), b: s.b.map(near) }));
    expect(pieces).toEqual([
      { kind: 'wall', a: [0, 0], b: [0.5, 0] },
      { kind: 'door', a: [0.5, 0], b: [1.4, 0] },
      { kind: 'wall', a: [1.4, 0], b: [4, 0] },
      { kind: 'wall', a: [4, 0], b: [4, 1] },
      { kind: 'window', a: [4, 1], b: [4, 2.2] },
      { kind: 'wall', a: [4, 2.2], b: [4, 3] },
    ]);
  });

  it('reads colors, dropping malformed ones', () => {
    const read = parseModelResult({
      app: 'room-scanner',
      roomId: 'r',
      finishes: [
        { part: 'w1', color: '#AABBCC' },
        {
          part: 'floor',
          color: '#c0b0a0',
          pattern: { kind: 'tiles', sizes: [{ valueCm: 60, status: 'ESTIMATED' }, {}] },
        },
        { part: 'ceiling', color: 'white' },
        { part: 'w2', color: '#123456', pattern: { kind: 'carpet', sizes: [] } },
        { color: '#000000' },
      ],
    })!;
    expect(read.finishes).toEqual([
      { part: 'w1', color: '#aabbcc' },
      {
        part: 'floor',
        color: '#c0b0a0',
        pattern: {
          kind: 'tiles',
          sizes: [
            { valueCm: 60, status: 'ESTIMATED' },
            { valueCm: null, status: 'PENDING' },
          ],
        },
      },
      { part: 'w2', color: '#123456' },
    ]);
    expect(result.finishes).toBeUndefined();
    expect(finishRows(result)).toEqual([]);
  });

  it("lists each part with its color, the user's own first, in the layout order", () => {
    const colored = {
      ...result,
      finishes: [
        { part: 'opening-1', color: '#b6ccdc' },
        { part: 'opening-2', color: '#8a6a4a' },
        { part: 'ceiling', color: '#f0f0f0' },
        {
          part: 'floor',
          color: '#c0b0a0',
          pattern: { kind: 'planks' as const, sizes: [{ valueCm: 18, status: 'ESTIMATED' as const }] },
        },
        { part: 'w2', color: '#dddddd' },
        { part: 'w1', color: '#eeeeee' },
      ],
    };
    const rows = finishRows(colored, { w2: '#ff0000' });
    expect(rows.map((r) => [r.part, r.kind, r.n, r.color, r.edited])).toEqual([
      ['w1', 'wall', 1, '#eeeeee', false],
      ['w2', 'wall', 2, '#ff0000', true],
      ['floor', 'floor', 0, '#c0b0a0', false],
      ['ceiling', 'ceiling', 0, '#f0f0f0', false],
      ['opening-2', 'door', 1, '#8a6a4a', false],
      ['opening-1', 'window', 1, '#b6ccdc', false],
    ]);
    expect(rows[2].pattern).toEqual({ kind: 'planks', sizesCm: [18], status: 'ESTIMATED' });
    expect(rows[0].pattern).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import type { SurfaceHit } from '../src/surface';
import { hitsFor, makeScene, PHOTO_H, PHOTO_W, placeAt, random, render, ROOM } from './synthetic-room';

/** A stand-in for the AR session: the synthetic room seen from wherever the test puts the camera. */
const fake = vi.hoisted(() => ({
  place: null as ArPlace | null,
  hits: [] as SurfaceHit[],
  onFrame: null as (() => void) | null,
  end: () => {},
}));

vi.mock('../src/ar-session', () => ({
  ArSession: {
    supported: () => Promise.resolve(true),
    start: () => {
      let done = () => {};
      const ended = new Promise<void>((resolve) => (done = resolve));
      const session = {
        ended,
        get now() {
          return fake.place ? { place: fake.place, time: 0 } : null;
        },
        get surfaceHits() {
          return fake.hits;
        },
        set onFrame(f: (() => void) | null) {
          fake.onFrame = f;
        },
        trackSurfaces: () => {},
        grab: () => {
          const scene = makeScene({ wallContrast: 3 });
          return Promise.resolve({
            pixels: render(scene, fake.place!),
            width: PHOTO_W,
            height: PHOTO_H,
            place: fake.place!,
          });
        },
        end: () => done(),
      };
      fake.end = () => done();
      return Promise.resolve(session);
    },
  },
}));

const { showEdgeTest } = await import('../src/views/edge-test');
const { addEdge, emptyRoom } = await import('../src/room-edges');

const { length: L, width: W, height: H } = ROOM;
const EYE: Vec3 = [L / 2, 1.4, W / 2];
const scene = makeScene({ wallContrast: 3 });
const rng = random(5);

function lookAt(target: Vec3) {
  const d = [target[0] - EYE[0], target[1] - EYE[1], target[2] - EYE[2]];
  fake.place = placeAt(
    EYE,
    (Math.atan2(d[0], -d[2]) * 180) / Math.PI,
    (Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180) / Math.PI,
  );
  fake.hits = hitsFor(scene, fake.place, rng);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
let clock = 0;

/** A few frames, each long enough after the last for a search, then waits for the searches. */
async function frames(n = 3) {
  for (let i = 0; i < n; i++) {
    clock += 1000;
    fake.onFrame?.();
    for (let k = 0; k < 5; k++) await settle();
  }
}

afterEach(() => vi.restoreAllMocks());

/** It renders the synthetic room for every search, about 3 s alone: more under the whole suite's load. */
const RENDERING_MS = 20_000;

describe('the live edge test', () => {
  it("offers the skirting board's height last typed on this phone", async () => {
    localStorage.setItem('roomScanner.skirtingCm', '10');
    const app = document.createElement('div');
    await showEdgeTest(app);
    expect((app.querySelector('[data-role=skirting]') as HTMLInputElement).value).toBe('10');
    localStorage.removeItem('roomScanner.skirtingCm');
  });

  it('names the wall marked over too short a stretch, and how much it needs', async () => {
    // A 4 × 3 m room kept with its first wall marked over only 30 cm.
    let room = emptyRoom();
    for (const [a, b] of [
      [
        [1.8, 0],
        [2.1, 0],
      ],
      [
        [4, 0.5],
        [4, 2.5],
      ],
      [
        [3, 3],
        [1, 3],
      ],
      [
        [0, 2.5],
        [0, 0.5],
      ],
    ] as [number, number][][])
      room = addEdge(room, { kind: 'floor', a: a as [number, number], b: b as [number, number] }, [2, 1.5]);
    localStorage.setItem(
      'roomScanner.lastEdgeTest',
      JSON.stringify({ savedAt: '2026-01-02T10:00:00.000Z', room, floorY: -1.4, skirtingM: null }),
    );
    const app = document.createElement('div');
    await showEdgeTest(app);
    expect(app.querySelector('[data-role=saved]')!.textContent).toMatch(
      /(Wall 1 is marked over too short a stretch.*1\.00 m)|(La pared 1 está marcada en un tramo muy corto.*1\.00 m)/,
    );
    localStorage.removeItem('roomScanner.lastEdgeTest');
  });

  it(
    'closes a room from four wall feet and a ceiling edge, aimed at with the reticle',
    async () => {
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      const app = document.createElement('div');
      document.body.append(app);
      await showEdgeTest(app);
      (app.querySelector('[data-act=start]') as HTMLButtonElement).click();
      await frames(1);
      const mark = app.querySelector('[data-act=mark]') as HTMLButtonElement;
      const step = () => app.querySelector('[data-role=step]')!.textContent;

      // The floor first, while looking down.
      lookAt([L / 2, 0, 0.6]);
      await frames(6);
      // Each wall's foot at the reticle; the one beyond the table off to its side, where the table
      // does not hide it (its top's edge would be taken for the foot, farther away).
      for (const target of [
        [L / 2, 0, 0],
        [L, 0, 0.6],
        [L / 2, 0, W],
        [0, 0, W / 2],
      ] as Vec3[]) {
        lookAt(target);
        await frames();
        expect(app.querySelector('[data-role=live]')!.textContent).toMatch(/floor|piso/);
        mark.click();
      }
      expect(step()).toMatch(/ceiling|techo/);
      lookAt([L / 2, H, 0]);
      await frames();
      mark.click();
      expect(step()).toMatch(/closed|cerrado/);

      (app.querySelector('[data-act=stop]') as HTMLButtonElement).click();
      for (let k = 0; k < 10; k++) await settle();
      const result = app.querySelector('[data-role=result]')!.textContent!;
      expect(result).toMatch(/4/);
      // The sides come out the room's: 4.20 and 3.40 m, within a few centimeters.
      const sides = [...result.matchAll(/(\d+\.\d\d) m/g)].map((m) => Number(m[1]));
      expect(sides).toHaveLength(5); // four sides and the height
      const height = sides.pop()!;
      const want = [W, W, L, L];
      sides.sort((x, y) => x - y).forEach((got, i) => expect(Math.abs(got - want[i])).toBeLessThan(0.05));
      expect(Math.abs(height - H)).toBeLessThan(0.05);

      // The result is kept on this phone: it shows again on the test's page, until cleared.
      expect(localStorage.getItem('roomScanner.lastEdgeTest')).toContain('walls');
      const again = document.createElement('div');
      document.body.append(again);
      await showEdgeTest(again);
      const saved = again.querySelector('[data-role=saved]')!;
      expect(saved.textContent).toMatch(/Last test|Última prueba/);
      expect([...saved.textContent!.matchAll(/(\d+\.\d\d) m/g)]).toHaveLength(5);
      (saved.querySelector('[data-act=forget]') as HTMLButtonElement).click();
      expect(saved.textContent).toBe('');
      expect(localStorage.getItem('roomScanner.lastEdgeTest')).toBeNull();
    },
    RENDERING_MS,
  );
});

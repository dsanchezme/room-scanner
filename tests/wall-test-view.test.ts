import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArPlace } from '../src/ar';
import type { Vec3 } from '../src/hull';
import type { SurfaceHit } from '../src/surface';
import { hitsFor, makeScene, placeAt, random, ROOM } from './synthetic-room';

/** A stand-in for the AR session: the synthetic room seen from wherever the test puts the camera. */
const fake = vi.hoisted(() => ({
  place: null as ArPlace | null,
  hits: [] as SurfaceHit[],
  onFrame: null as (() => void) | null,
}));

vi.mock('../src/ar-session', () => ({
  ArSession: {
    supported: () => Promise.resolve(true),
    start: () => {
      let done = () => {};
      const ended = new Promise<void>((resolve) => (done = resolve));
      return Promise.resolve({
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
        end: () => done(),
      });
    },
  },
}));

// Measuring with the phone's edge needs no depth model: it must not be downloaded.
const load = vi.hoisted(() => vi.fn());
vi.mock('../src/depth-model', () => ({ DepthModel: { load }, MODEL_BYTES: 27_000_000 }));

const { showPhotoDepthTest } = await import('../src/views/photo-depth-test');

const { length: L } = ROOM;
const scene = makeScene({ wallContrast: 3 });
const rng = random(7);
const EYE: Vec3 = [L / 2 + 0.6, 1.4, 2.5];

/** The camera at `eye` looking at a point of the room (room coordinates), with the hits it gives. */
function lookAt(target: Vec3, eye: Vec3 = EYE) {
  const d = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
  fake.place = placeAt(
    eye,
    (Math.atan2(d[0], -d[2]) * 180) / Math.PI,
    (Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180) / Math.PI,
  );
  fake.hits = hitsFor(scene, fake.place, rng);
}

/** The phone upright with its right edge 2 cm from a wall: `yaw` turns its camera along the wall. */
function edgeOn(at: Vec3, yaw: number) {
  fake.place = placeAt(at, yaw, 0);
  fake.hits = [];
}

const settle = async () => {
  for (let k = 0; k < 5; k++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** A few frames, each long enough after the last for the step to be shown again. */
let clock = 0;
async function frames(n = 3) {
  for (let i = 0; i < n; i++) {
    clock += 1000;
    fake.onFrame?.();
    await settle();
  }
}

afterEach(() => vi.restoreAllMocks());

describe('the guided wall test', () => {
  it('asks how to measure, the phone’s edge first', async () => {
    const app = document.createElement('div');
    await showPhotoDepthTest(app);
    const methods = [...app.querySelectorAll<HTMLInputElement>('[name=wall-method]')];
    expect(methods.map((m) => m.value)).toEqual(['touch', 'foot', 'photo']);
    expect(methods[0].checked).toBe(true);
  });

  it("walks through the floor, the tape and the tape's wall, and refuses another wall", async () => {
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const app = document.createElement('div');
    document.body.append(app);
    await showPhotoDepthTest(app);
    (app.querySelector('[data-act=start]') as HTMLButtonElement).click();
    await settle();
    expect(load).not.toHaveBeenCalled();
    const target = () => app.querySelector('[data-role=target]')!.textContent;
    const step = () => app.querySelector('[data-role=step]')!.textContent;
    const button = (act: string) => app.querySelector(`[data-act=${act}]`) as HTMLButtonElement;
    const last = () => app.querySelector('[data-role=last]')!.textContent;

    // The floor first, then the tape: from the wall at z = 0 into the room, at x = L / 2.
    expect(target()).toBe('');
    lookAt([L / 2, 0, 1]);
    await frames(8);
    for (const meters of [1, 2, 3]) {
      lookAt([L / 2, 0, meters]);
      await frames(1);
      expect(target()).toMatch(/TAPE|CINTA/);
      expect(button('tape').hidden).toBe(false);
      expect(button('touch').hidden).toBe(true);
      button('tape').click();
      await settle();
    }

    // The tape's wall, touched with the phone's edge: two touches per measurement, named.
    expect(target()).toMatch(/TAPE.S WALL|PARED DE LA CINTA/);
    expect(step()).toMatch(/1 (of|de) 4/);
    expect(button('tape').hidden).toBe(true);
    for (let n = 0; n < 4; n++) {
      edgeOn([0.8 + n * 0.3, 1.2, 0.02], -90);
      await frames(1);
      button('touch').click();
      await settle();
      expect(step()).toMatch(/(touch|apoyo) 2 (of|de) 2/);
      edgeOn([1.5 + n * 0.3, 1.2, 0.02], -90);
      button('touch').click();
      await settle();
      // The side wall at x = 0, touched by mistake once: refused, and the measurement starts again.
      if (n === 1) {
        edgeOn([0.02, 1.2, 1], 180);
        button('touch').click();
        await settle();
        edgeOn([0.02, 1.2, 2], 180);
        button('touch').click();
        await settle();
        expect(last()).toMatch(/Not saved|No se guardó/);
        expect(step()).toMatch(/3 (of|de) 4, (touch|apoyo) 1 (of|de) 2/);
      }
    }
    await frames(1);
    expect(step()).toMatch(/4 (measurements|mediciones)/);

    button('stop').click();
    await settle();
    const result = app.querySelector('[data-role=result]')!.textContent!;
    expect(result).toMatch(/phone.s edge|canto del teléfono/);
    expect(result).toMatch(/Good|Buena/);
  });

  it('finds the floor again when the phone would be held too high above it', async () => {
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const app = document.createElement('div');
    document.body.append(app);
    await showPhotoDepthTest(app);
    (app.querySelector('[data-act=start]') as HTMLButtonElement).click();
    await settle();
    // The floor found, then the phone 2.3 m above it (a floor found too low, from reflections).
    lookAt([L / 2, 0, 1]);
    await frames(9);
    lookAt([L / 2, 0, 1], [L / 2 + 0.6, 2.3, 2.5]);
    (app.querySelector('[data-act=tape]') as HTMLButtonElement).click();
    await settle();
    // The floor is forgotten (the step goes back to it) and no tape mark was kept.
    expect(app.querySelector('[data-role=last]')!.textContent).toMatch(/2\.30/);
    expect(app.querySelector('[data-role=target]')!.textContent).toMatch(/FLOOR|PISO/);
    expect((app.querySelector('[data-act=tape]') as HTMLButtonElement).textContent).toMatch(/1 m/);
    (app.querySelector('[data-act=stop]') as HTMLButtonElement).click();
    await settle();
  });
});

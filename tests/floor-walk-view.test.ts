import { describe, expect, it, vi } from 'vitest';
import type { ArPlace } from '../src/ar';
import { placeAt } from './synthetic-room';

/** A stand-in for the AR session: the phone turning slowly where the test puts it. */
const fake = vi.hoisted(() => ({ x: 1, end: () => {} }));

/** Where the phone is now: turning 20° a second, at `fake.x` meters along the floor. */
const placeNow = (): ArPlace => placeAt([fake.x, 1.4, 1.5], ((performance.now() / 1000) * 20) % 360, -5);

/** A picture with plenty of detail, so every photo is sharp and textured. */
function noisy(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  let s = 7;
  for (let i = 0; i < data.length; i += 4) {
    s = (s * 16807) % 2147483647;
    const v = 60 + (s % 140);
    data.set([v, v, v, 255], i);
  }
  return data;
}

vi.mock('../src/ar-session', () => ({
  ArSession: {
    supported: () => Promise.resolve(true),
    start: () => {
      let done = () => {};
      const ended = new Promise<void>((resolve) => (done = resolve));
      fake.end = () => done();
      return Promise.resolve({
        ended,
        get now() {
          return { place: placeNow(), time: 0 };
        },
        trackSurfaces: () => {},
        grab: (size: { width: number; height: number } | null) => {
          const { width, height } = size ?? { width: 64, height: 48 };
          return Promise.resolve({ pixels: noisy(width, height), width, height, place: placeNow(), surface: [] });
        },
        end: () => done(),
      });
    },
  },
}));
vi.mock('../src/views/ar-capture', () => ({
  toJpeg: () => Promise.resolve(new Blob(['jpeg'])),
  showFailure: () => {},
}));

const db = await import('../src/db');
const { openFloorWalk } = await import('../src/views/floor-walk');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('walking a whole floor', () => {
  it('puts the photos of each room in a space of its own on the floor', async () => {
    const project = db.newProject('Sample house');
    await db.saveProject(project);
    // A kitchen is already on the floor: the new one gets a number.
    await db.saveRoom(db.newRoom(project.id, 'Kitchen', '1', 'room', Date.now(), 'ar'));
    const root = document.createElement('div');
    document.body.append(root);
    let exited = false;
    const walking = openFloorWalk(root, project.id, '1', () => (exited = true));
    await wait(50);
    // The first room, picked before the camera opens.
    (root.querySelector('[data-name="Living room"]') as HTMLButtonElement).click();
    await wait(2500);
    expect(root.querySelector('[data-role=room]')!.textContent).toBe('Living room');
    expect(root.querySelector('[data-role=stats]')!.textContent).toMatch(/^Scanning · 0:0\d · \d+ m · \d+ photos$/);

    // Into the next room: no photos while its name is chosen.
    fake.x = 4;
    (root.querySelector('[data-act=room]') as HTMLButtonElement).click();
    await wait(50);
    (root.querySelector('[data-role=names] [data-name="Kitchen 2"]') as HTMLButtonElement).click();
    await wait(2500);
    expect(root.querySelector('[data-role=room]')!.textContent).toBe('Kitchen 2');

    // Paused: the count stands still.
    (root.querySelector('[data-act=pause]') as HTMLButtonElement).click();
    await wait(300);
    const pausedStats = root.querySelector('[data-role=stats]')!.textContent;
    expect(pausedStats).toMatch(/^Paused/);
    await wait(900);
    expect(root.querySelector('[data-role=stats]')!.textContent).toBe(pausedStats);

    (root.querySelector('[data-act=finish]') as HTMLButtonElement).click();
    await walking;
    expect(exited).toBe(true);

    const spaces = (await db.listRooms(project.id)).filter((r) => r.floor === '1');
    const living = spaces.find((r) => r.name === 'Living room')!;
    const kitchen = spaces.find((r) => r.name === 'Kitchen 2')!;
    expect(living.roomMode).toBe('ar');
    const [livingShots, kitchenShots] = await Promise.all([db.listShots(living.id), db.listShots(kitchen.id)]);
    expect(livingShots.length).toBeGreaterThanOrEqual(2);
    expect(kitchenShots.length).toBeGreaterThanOrEqual(2);
    // Every photo keeps its pose, in the walk's one AR space: the kitchen's taken 3 m on.
    const xOf = (shots: typeof kitchenShots) => shots.map((s) => s.ar!.view[12]);
    expect(Math.min(...xOf(kitchenShots)) - Math.max(...xOf(livingShots))).toBeGreaterThan(2);
  }, 15000);
});

import { describe, expect, it } from 'vitest';
import {
  decideAr,
  decideMat,
  decideOrbit,
  MAT_RATE,
  matTurnRate,
  OrbitRingProgress,
  pitchOffBand,
  slotSpacing,
  walkArrow,
  type OrbitInput,
} from '../src/orbit';
import { KIND_PROFILES } from '../src/kinds';

const [middle, high] = KIND_PROFILES.object.rings;
const goodFrame = { sharpness: 5, texture: 0.1, clipped: 0 };

const input = (over: Partial<OrbitInput> = {}): OrbitInput => ({
  frame: goodFrame,
  sensorsAvailable: true,
  rotationRateDps: 0,
  msSinceLastShot: 10_000,
  ring: middle,
  pitchDeg: middle.pitchDeg,
  aim: { slot: { id: 0, headingDeg: 0 }, turnDeg: 0 },
  isLastRing: false,
  ...over,
});

describe('OrbitRingProgress', () => {
  it('spreads the slots evenly around the object, starting where the camera points', () => {
    const ring = new OrbitRingProgress(middle, 350);
    expect(ring.slots).toHaveLength(24);
    expect(slotSpacing(middle)).toBe(15);
    expect(ring.slots[0].headingDeg).toBe(350);
    expect(ring.slots[1].headingDeg).toBe(5);
  });

  it('fills the slot whose share of the circle holds the heading, once', () => {
    const ring = new OrbitRingProgress(high, 0); // 12 slots, 30° apart
    expect(ring.markShot(14)?.id).toBe(0);
    expect(ring.markShot(2)).toBeNull(); // slot 0 is done; slots 1 and 11 are 28° and 32° away
    expect(ring.markShot(-20)?.id).toBe(11);
    expect(ring.doneCount).toBe(2);
    expect(ring.progress()).toBeCloseTo(2 / 12);
  });

  it('points to the nearest pending slot, on either side', () => {
    const ring = new OrbitRingProgress(high, 0);
    ring.markShot(0);
    ring.markShot(30);
    expect(ring.nearestPending(25)).toEqual({ slot: { id: 2, headingDeg: 60 }, turnDeg: 35 });
    expect(ring.nearestPending(5)).toEqual({ slot: { id: 11, headingDeg: 330 }, turnDeg: -35 });
  });

  it('is complete when every slot has a photo', () => {
    const ring = new OrbitRingProgress(high, 0);
    for (let h = 0; h < 360; h += 30) ring.markShot(h);
    expect(ring.complete).toBe(true);
    expect(ring.nearestPending(0)).toBeNull();
  });
});

describe('pitchOffBand', () => {
  it('is zero inside the band and signed outside it', () => {
    expect(pitchOffBand(middle, -30)).toBe(0);
    expect(pitchOffBand(middle, -44)).toBe(0);
    expect(pitchOffBand(middle, -50)).toBe(-5); // too steep
    expect(pitchOffBand(middle, -10)).toBe(5); // too level
  });
});

describe('walkArrow', () => {
  it('asks to walk right for slots at lower headings', () => {
    expect(walkArrow(-40)).toBe('right');
    expect(walkArrow(40)).toBe('left');
  });
});

describe('decideOrbit', () => {
  it('falls back to the manual shutter without sensors', () => {
    expect(decideOrbit(input({ sensorsAvailable: false })).message).toBe('guide.noSensors');
    expect(decideOrbit(input({ pitchDeg: null })).message).toBe('guide.noSensors');
  });

  it('says the ring or the whole object is done', () => {
    expect(decideOrbit(input({ aim: null })).message).toBe('guide.ringDone');
    expect(decideOrbit(input({ aim: null, isLastRing: true })).message).toBe('guide.objectDone');
  });

  it('corrects the height before anything else', () => {
    expect(decideOrbit(input({ pitchDeg: -70 }))).toEqual({
      shoot: false,
      message: 'guide.orbitLower',
      arrow: 'down',
    });
    expect(decideOrbit(input({ pitchDeg: 0, aim: { slot: { id: 3, headingDeg: 45 }, turnDeg: 45 } }))).toEqual({
      shoot: false,
      message: 'guide.orbitHigher',
      arrow: 'up',
    });
  });

  it('asks to walk towards the next slot', () => {
    const decision = decideOrbit(input({ aim: { slot: { id: 23, headingDeg: 345 }, turnDeg: -15 } }));
    expect(decision).toEqual({ shoot: false, message: 'guide.walkAround', arrow: 'right' });
  });

  it('waits for a steady, sharp frame', () => {
    expect(decideOrbit(input({ rotationRateDps: 30 })).message).toBe('guide.holdStill');
    expect(decideOrbit(input({ frame: { ...goodFrame, sharpness: 0.2 } })).message).toBe('guide.waitSharp');
  });

  it('shoots on the slot, not faster than the minimum interval', () => {
    expect(decideOrbit(input())).toEqual({ shoot: true, message: 'guide.shooting', arrow: null });
    expect(decideOrbit(input({ msSinceLastShot: 100 })).shoot).toBe(false);
  });

  it('still shoots with glare or a blank surface, with a hint', () => {
    expect(decideOrbit(input({ frame: { ...goodFrame, clipped: 0.5 } }))).toMatchObject({
      shoot: true,
      message: 'guide.glare',
    });
    expect(decideOrbit(input({ frame: { ...goodFrame, texture: 0 } })).message).toBe('guide.lowTexture');
  });

  it('waits while the chosen object is out of view', () => {
    expect(decideOrbit(input({ target: { lost: true, offCenter: 0 } }))).toEqual({
      shoot: false,
      message: 'guide.objectLost',
      arrow: null,
    });
  });

  it('asks to center the chosen object before shooting', () => {
    expect(decideOrbit(input({ target: { lost: false, offCenter: 0.8 } })).message).toBe('guide.centerObject');
    expect(decideOrbit(input({ target: { lost: false, offCenter: 0.2 } })).shoot).toBe(true);
  });
});

describe('decideMat', () => {
  const base = input();
  const rest = {
    frame: base.frame,
    rotationRateDps: 0,
    msSinceLastShot: 10_000,
    ring: middle,
    aim: base.aim,
    isLastRing: false,
  };
  const at = (pitchDeg: number) => ({ pitchDeg, headingDeg: 0 });

  it('asks to point at the mat while it is not seen', () => {
    expect(decideMat({ ...rest, mat: null })).toEqual({ shoot: false, message: 'guide.matFind', arrow: null });
    // A finished ring needs no mat to say so.
    expect(decideMat({ ...rest, aim: null, mat: null }).message).toBe('guide.ringDone');
  });

  it('uses the height the mat gives, and asks to go round or turn the mat', () => {
    expect(decideMat({ ...rest, mat: at(middle.pitchDeg) }).shoot).toBe(true);
    expect(decideMat({ ...rest, mat: at(-80) }).message).toBe('guide.orbitLower');
    const far = decideMat({ ...rest, aim: { slot: { id: 3, headingDeg: 45 }, turnDeg: 45 }, mat: at(middle.pitchDeg) });
    expect(far).toEqual({ shoot: false, message: 'guide.matAround', arrow: 'left' });
  });

  it('waits for a slower turn when the mat turns too fast for sharp photos', () => {
    // The phone stands still (its sensors see no turn) while the mat spins on a plate.
    const spinning = { ...at(middle.pitchDeg), turnDps: 40 };
    expect(decideMat({ ...rest, mat: spinning })).toEqual({ shoot: false, message: 'guide.matSlower', arrow: null });
    expect(decideMat({ ...rest, mat: { ...spinning, turnDps: 8 } }).shoot).toBe(true);
    expect(decideMat({ ...rest, mat: { ...spinning, turnDps: null } }).shoot).toBe(true);
    // A finished ring is said whatever the speed.
    expect(decideMat({ ...rest, aim: null, mat: spinning }).message).toBe('guide.ringDone');
  });
});

describe('matTurnRate', () => {
  it('measures over half a second or more, so a degree of noise is not a turn', () => {
    // Fixes every 200 ms, jittering by a degree on a still mat.
    const fixes = [0, 1, 0, 1, 0].map((headingDeg, i) => ({ headingDeg, at: i * 200 }));
    let recent: typeof fixes = [];
    let last: number | null = null;
    for (const fix of fixes) ({ turnDps: last, recent } = matTurnRate(recent, fix));
    expect(last).not.toBeNull();
    expect(last!).toBeLessThan(5);
  });

  it('tells a mat turned 30° a second, across the 0°/360° seam', () => {
    let recent: { headingDeg: number; at: number }[] = [];
    let last: number | null = null;
    for (let i = 0; i <= 5; i++) {
      ({ turnDps: last, recent } = matTurnRate(recent, { headingDeg: (350 + i * 6) % 360, at: i * 200 }));
    }
    expect(last).toBeCloseTo(30, 5);
  });

  it('says nothing until the fixes span enough time, and forgets old ones', () => {
    expect(matTurnRate([], { headingDeg: 0, at: 0 }).turnDps).toBeNull();
    expect(matTurnRate([{ headingDeg: 0, at: 0 }], { headingDeg: 10, at: 200 }).turnDps).toBeNull();
    const old = matTurnRate([{ headingDeg: 0, at: 0 }], { headingDeg: 10, at: MAT_RATE.MAX_MS + 1 });
    expect(old.turnDps).toBeNull();
    expect(old.recent).toHaveLength(1);
  });
});

describe('decideAr', () => {
  const base = input();
  const rest = {
    frame: base.frame,
    rotationRateDps: 0,
    msSinceLastShot: 10_000,
    ring: middle,
    aim: base.aim,
    isLastRing: false,
  };

  it('asks to find the surroundings again while tracking is lost', () => {
    expect(decideAr({ ...rest, pitchDeg: null })).toEqual({ shoot: false, message: 'guide.arLost', arrow: null });
    expect(decideAr({ ...rest, aim: null, pitchDeg: null }).message).toBe('guide.ringDone');
  });

  it('asks to come closer to a small object without stopping, and to step back when it does not fit', () => {
    const at = { ...rest, pitchDeg: middle.pitchDeg };
    expect(decideAr({ ...at, fill: 0.5 }).message).toBe('guide.shooting');
    expect(decideAr({ ...at, fill: 0.15 })).toEqual({ shoot: true, message: 'guide.arCloser', arrow: null });
    // So small that its outline would be a guess: nothing is shot until the user comes closer.
    expect(decideAr({ ...at, fill: 0.08 })).toEqual({ shoot: false, message: 'guide.arCloser', arrow: null });
    expect(decideAr({ ...at, fill: 0.9 })).toEqual({ shoot: false, message: 'guide.arBack', arrow: null });
    expect(decideAr({ ...at, fill: null }).shoot).toBe(true);
  });

  it('uses the height AR measures and keeps the object in the picture', () => {
    expect(decideAr({ ...rest, pitchDeg: middle.pitchDeg }).shoot).toBe(true);
    expect(decideAr({ ...rest, pitchDeg: -80 }).message).toBe('guide.orbitLower');
    expect(decideAr({ ...rest, pitchDeg: middle.pitchDeg, target: { lost: true, offCenter: 1 } }).message).toBe(
      'guide.objectLost',
    );
  });
});

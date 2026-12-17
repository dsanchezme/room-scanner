import { describe, expect, it } from 'vitest';
import { APPEARANCE_SIDE, appearance, appearanceChange, decideHand, HAND_GUIDANCE, type HandInput } from '../src/hand';

const goodFrame = { sharpness: 5, texture: 0.1, clipped: 0 };
const input = (over: Partial<HandInput> = {}): HandInput => ({
  frame: goodFrame,
  sensorsAvailable: true,
  rotationRateDps: 0,
  msSinceLastShot: 5_000,
  target: { lost: false, offCenter: 0.1 },
  changeSinceShot: 0.5,
  changeSinceLook: 0.1,
  ...over,
});

/** A side × side RGBA picture with a bright square at (x, y). */
function picture(x: number, y: number, light = 1): Uint8ClampedArray {
  const n = APPEARANCE_SIDE;
  const rgba = new Uint8ClampedArray(n * n * 4);
  for (let py = 0; py < n; py++) {
    for (let px = 0; px < n; px++) {
      const on = px >= x && px < x + 6 && py >= y && py < y + 6;
      rgba.set([...[on ? 220 : 60, on ? 200 : 50, on ? 180 : 40].map((v) => v * light), 255], (py * n + px) * 4);
    }
  }
  return rgba;
}

describe('appearance', () => {
  it('ignores a change of light, but not a change of the picture', () => {
    const a = appearance(picture(4, 4));
    expect(appearanceChange(a, appearance(picture(4, 4, 0.7)))).toBeLessThan(0.05);
    expect(appearanceChange(a, appearance(picture(14, 12)))).toBeGreaterThan(HAND_GUIDANCE.minChange);
    expect(appearanceChange(a, a)).toBe(0);
  });

  it('refuses pictures of the wrong size', () => {
    expect(() => appearance(new Uint8ClampedArray(8))).toThrow();
    expect(() => appearanceChange(new Float32Array(2), new Float32Array(3))).toThrow();
  });
});

describe('decideHand', () => {
  it('needs the object chosen, and in view', () => {
    expect(decideHand(input({ target: null })).message).toBe('hand.needsObject');
    expect(decideHand(input({ target: { lost: true, offCenter: 0 } })).message).toBe('guide.objectLost');
  });

  it('asks to keep the phone still and the object centered', () => {
    expect(decideHand(input({ rotationRateDps: 40 })).message).toBe('hand.phoneStill');
    // Without sensors the phone's own movement cannot be checked: carry on.
    expect(decideHand(input({ rotationRateDps: 40, sensorsAvailable: false })).shoot).toBe(true);
    expect(decideHand(input({ target: { lost: false, offCenter: 0.8 } })).message).toBe('guide.centerObject');
  });

  it('asks to turn more slowly when the object blurs past', () => {
    expect(decideHand(input({ changeSinceLook: 0.9 })).message).toBe('hand.slower');
  });

  it('waits until the object has turned enough since the last photo', () => {
    expect(decideHand(input({ changeSinceShot: 0.1 }))).toEqual({
      shoot: false,
      message: 'hand.keepTurning',
      arrow: null,
    });
  });

  it('shoots the first photo, and later ones once turned, sharp and not too soon', () => {
    expect(decideHand(input({ changeSinceShot: null, changeSinceLook: null })).shoot).toBe(true);
    expect(decideHand(input())).toEqual({ shoot: true, message: 'guide.shooting', arrow: null });
    expect(decideHand(input({ msSinceLastShot: 100 })).shoot).toBe(false);
    expect(decideHand(input({ frame: { ...goodFrame, sharpness: 0.1 } })).message).toBe('guide.waitSharp');
    expect(decideHand(input({ frame: { ...goodFrame, clipped: 0.5 } })).message).toBe('guide.glare');
  });
});

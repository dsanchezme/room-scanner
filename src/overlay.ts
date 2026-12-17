import type { Spot } from './spots';
import type { OrbitRingProgress } from './orbit';
import { signedTurn } from './sensors';
import type { Mask } from './hull';
import { coverTransform, frameToScreen, type NormRect, type Size } from './selection';

/**
 * AR-style overlay drawn over the camera preview: the target dots of the current place, placed
 * where they are relative to the camera, and a reticle in the middle of the screen. When scanning
 * an object (orbit pattern) it draws instead a map of the walk around the object: a ring of
 * segments, one per photo position, with the user's place at the bottom, and the outline of the
 * object the user chose by tapping it.
 */

/**
 * Vertical field of view of the preview, in degrees. The main camera of a typical phone held in
 * portrait covers about 69° vertically; the preview fills the screen height, so this sets the scale.
 */
export const PREVIEW_VFOV_DEG = 69;

export interface ScreenPoint {
  x: number;
  y: number;
}

/**
 * Projects a direction onto the screen, relative to the camera direction. Small-angle (equirectangular)
 * approximation, which is accurate enough near the centre where the user is aiming.
 */
export function toScreen(
  camera: { headingDeg: number; pitchDeg: number },
  target: { headingDeg: number; pitchDeg: number },
  width: number,
  height: number,
  vfovDeg = PREVIEW_VFOV_DEG,
): ScreenPoint {
  const pxPerDeg = height / vfovDeg;
  const turn = signedTurn(camera.headingDeg, target.headingDeg) * Math.cos((camera.pitchDeg * Math.PI) / 180);
  return {
    x: width / 2 + turn * pxPerDeg,
    y: height / 2 - (target.pitchDeg - camera.pitchDeg) * pxPerDeg,
  };
}

/**
 * Angle on the screen (radians, canvas convention: 0 = right, clockwise) of an orbit slot in the
 * walk map. The map is drawn from above with the user always at the bottom (π/2): positions they
 * reach by walking right appear to their right. Walking right turns the camera heading down
 * (see `walkArrow` in `orbit.ts`), so a negative turn moves a slot towards 0 (the right side).
 */
export function orbitMapAngle(cameraHeadingDeg: number, slotHeadingDeg: number): number {
  return ((90 + signedTurn(cameraHeadingDeg, slotHeadingDeg)) * Math.PI) / 180;
}

function drawOrbitMap(
  ctx: CanvasRenderingContext2D,
  ring: OrbitRingProgress,
  headingDeg: number,
  width: number,
  height: number,
) {
  // Top right, like a map, below the guidance message and clear of the bottom controls.
  const radius = Math.min(width, height) * 0.13;
  const cx = width - radius - 28;
  const cy = Math.min(height * 0.5, 150 + radius);
  const half = Math.PI / ring.slots.length;
  ctx.lineWidth = Math.max(6, radius * 0.22);
  ctx.lineCap = 'butt';
  for (const slot of ring.slots) {
    const angle = orbitMapAngle(headingDeg, slot.headingDeg);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, angle - half * 0.8, angle + half * 0.8);
    ctx.strokeStyle = ring.isDone(slot) ? 'rgba(34,197,94,0.95)' : 'rgba(255,255,255,0.55)';
    ctx.stroke();
  }
  // The object in the middle, the user at the bottom.
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(cx - radius * 0.22, cy - radius * 0.22, radius * 0.44, radius * 0.44);
  ctx.beginPath();
  ctx.arc(cx, cy + radius, radius * 0.18, 0, Math.PI * 2);
  ctx.fillStyle = '#4da3ff';
  ctx.fill();
}

/** Color of the chosen object's outline (the app's accent). */
const OUTLINE_RGB = [77, 163, 255] as const;

/**
 * The chosen object's mask as RGBA pixels for the screen: its edge solid, its inside lightly
 * tinted, the rest transparent.
 */
export function outlinePixels(mask: Mask): Uint8ClampedArray<ArrayBuffer> {
  const { width: w, height: h, data } = mask;
  const out = new Uint8ClampedArray(w * h * 4);
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue;
      const edge = !on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1);
      const p = (y * w + x) * 4;
      out.set([...OUTLINE_RGB, edge ? 255 : 70], p);
    }
  }
  return out;
}

const outlineCache = new WeakMap<Mask, HTMLCanvasElement>();

function drawOutline(ctx: CanvasRenderingContext2D, outline: { mask: Mask; frame: Size }, view: Size) {
  let image = outlineCache.get(outline.mask);
  if (!image) {
    image = document.createElement('canvas');
    image.width = outline.mask.width;
    image.height = outline.mask.height;
    image
      .getContext('2d')
      ?.putImageData(new ImageData(outlinePixels(outline.mask), outline.mask.width, outline.mask.height), 0, 0);
    outlineCache.set(outline.mask, image);
  }
  const { scale, offsetX, offsetY } = coverTransform(view, outline.frame);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(image, offsetX, offsetY, outline.frame.width * scale, outline.frame.height * scale);
}

/** Dashed corners around each object the user could tap. */
function drawHints(ctx: CanvasRenderingContext2D, hints: { boxes: NormRect[]; frame: Size }, view: Size) {
  ctx.save();
  ctx.strokeStyle = `rgba(${OUTLINE_RGB.join(',')}, 0.9)`;
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  for (const box of hints.boxes) {
    const a = frameToScreen({ x: box.x, y: box.y }, view, hints.frame);
    const b = frameToScreen({ x: box.x + box.w, y: box.y + box.h }, view, hints.frame);
    ctx.beginPath();
    ctx.roundRect(a.x, a.y, b.x - a.x, b.y - a.y, 10);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawOverlay(
  canvas: HTMLCanvasElement,
  spot: Spot | null,
  camera: { headingDeg: number | null; pitchDeg: number | null },
  aligned: boolean,
  ring: OrbitRingProgress | null = null,
  /** The chosen object's latest outline, in a mask of the whole camera frame. */
  outline: { mask: Mask; frame: Size } | null = null,
  /** Objects the user could choose, before they tap one. */
  hints: { boxes: NormRect[]; frame: Size } | null = null,
) {
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (hints) drawHints(ctx, hints, { width, height });
  if (outline) drawOutline(ctx, outline, { width, height });

  const dotRadius = Math.max(14, width * 0.045);
  if (spot && camera.headingDeg != null && camera.pitchDeg != null) {
    const cam = { headingDeg: camera.headingDeg, pitchDeg: camera.pitchDeg };
    for (const target of spot.targets) {
      const p = toScreen(cam, target, width, height);
      if (p.x < -dotRadius || p.x > width + dotRadius || p.y < -dotRadius || p.y > height + dotRadius) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius, 0, Math.PI * 2);
      if (spot.isDone(target)) {
        ctx.fillStyle = 'rgba(34,197,94,0.85)';
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
      }
    }
  }

  if (ring && camera.headingDeg != null) drawOrbitMap(ctx, ring, camera.headingDeg, width, height);

  // Reticle.
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, dotRadius * 1.6, 0, Math.PI * 2);
  ctx.lineWidth = 4;
  ctx.strokeStyle = aligned ? '#22c55e' : 'rgba(255,255,255,0.9)';
  ctx.stroke();
}

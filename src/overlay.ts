import type { Spot } from './spots';
import { signedTurn } from './sensors';

/**
 * AR-style overlay drawn over the camera preview: the target dots of the current place, placed
 * where they are relative to the camera, and a reticle in the middle of the screen.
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

export function drawOverlay(
  canvas: HTMLCanvasElement,
  spot: Spot | null,
  camera: { headingDeg: number | null; pitchDeg: number | null },
  aligned: boolean,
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

  // Reticle.
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, dotRadius * 1.6, 0, Math.PI * 2);
  ctx.lineWidth = 4;
  ctx.strokeStyle = aligned ? '#22c55e' : 'rgba(255,255,255,0.9)';
  ctx.stroke();
}

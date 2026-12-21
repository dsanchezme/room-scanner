import { cameraCenter, type ArPlace } from '../ar';
import type { SessionTrace } from '../room-trace';
import { mapFit, type CoverState, type RoomCoverage } from '../wall-coverage';

/**
 * The small plan over a walk with a trace: the room seen from above, each wall colored by how
 * much the photos have seen of it (red still to film, amber partly, green done), the floor
 * filled the same way, the ceiling as a dashed outline inside, and where the phone is and looks.
 * The part that most needs photos is drawn thicker. Device code, kept thin: what counts as
 * seen is `wall-coverage.ts`.
 */

const COLORS: Record<CoverState, string> = { todo: '#f56565', partly: '#ffb020', done: '#48bb78' };

export function drawCoverageMap(
  canvas: HTMLCanvasElement,
  trace: SessionTrace,
  coverage: RoomCoverage,
  place: ArPlace | null,
) {
  const ratio = devicePixelRatio || 1;
  const [w, h] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, w, h);
  const corners = trace.corners;
  const at = mapFit(corners, w, h, 12 * ratio);
  const missing = coverage.missing();
  const outline = (inset: number) => {
    // Pulled towards the middle by `inset` (share), for the ceiling's outline.
    const [mx, mz] = [
      corners.reduce((s, c) => s + c[0], 0) / corners.length,
      corners.reduce((s, c) => s + c[2], 0) / corners.length,
    ];
    g.beginPath();
    corners.forEach((c, i) => {
      const [x, y] = at(c[0] + (mx - c[0]) * inset, c[2] + (mz - c[2]) * inset);
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    });
    g.closePath();
  };

  outline(0);
  g.globalAlpha = 0.35;
  g.fillStyle = COLORS[coverage.state({ kind: 'floor' })];
  g.fill();
  g.globalAlpha = 1;

  if (coverage.targets().some((t) => t.kind === 'ceiling')) {
    outline(0.18);
    g.setLineDash([4 * ratio, 4 * ratio]);
    g.lineWidth = (missing?.kind === 'ceiling' ? 3 : 1.5) * ratio;
    g.strokeStyle = COLORS[coverage.state({ kind: 'ceiling' })];
    g.stroke();
    g.setLineDash([]);
  }

  g.lineCap = 'round';
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length];
    const target = { kind: 'wall', wall: i } as const;
    g.beginPath();
    g.moveTo(...at(a[0], a[2]));
    g.lineTo(...at(b[0], b[2]));
    g.lineWidth = (missing?.kind === 'wall' && missing.wall === i ? 7 : 4) * ratio;
    g.strokeStyle = COLORS[coverage.state(target)];
    g.stroke();
  });

  if (place) {
    const c = cameraCenter(place);
    const [x, y] = at(c[0], c[2]);
    // The camera looks along −Z of its own frame.
    const [fx, fz] = [-place.view[8], -place.view[10]];
    const n = Math.hypot(fx, fz) || 1;
    const reach = 14 * ratio;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (fx / n) * reach, y + (fz / n) * reach);
    g.lineWidth = 2 * ratio;
    g.strokeStyle = '#fff';
    g.stroke();
    g.beginPath();
    g.arc(x, y, 4 * ratio, 0, Math.PI * 2);
    g.fillStyle = '#fff';
    g.fill();
  }
}

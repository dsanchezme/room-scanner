/**
 * A straight edge in a camera picture near a point (pure), for finding a room's edges live in AR
 * (`views/edge-test.ts`): where a wall meets the floor, another wall or the ceiling. Those meet
 * along straight lines that show as a change of shade in the picture even on plain walls, since
 * two surfaces at an angle catch the light differently; nothing about depth is needed, so it runs
 * several times a second on a phone.
 *
 * Around the point, the picture's gradients (Sobel) vote for lines (Hough: each strong pixel votes
 * for lines across its gradient, near the point counting more). The best line is refitted to the
 * pixels on it, and its stretch is the longest unbroken run of them through the part nearest the
 * point. Shares of the picture's width and height throughout, top left is 0, 0.
 */

export const EDGES = {
  /** Half the searched square, as a share of the picture's width. */
  radius: 0.18,
  /** Pixels voting: those whose gradient is at least this share of the window's strongest… */
  strongShare: 0.25,
  /** …and at least this (0–255 grey levels per pixel). */
  minGradient: 3,
  /** Line angles tried (degrees apart), and how far from its gradient a pixel votes (degrees). */
  angleStepDeg: 2,
  voteSpreadDeg: 4,
  /** A pixel is on the line within this distance (pixels) and this angle of its gradient (degrees). */
  onLinePx: 1.5,
  onLineDeg: 20,
  /** A run along the line may skip this many pixels. */
  maxGapPx: 4,
  /** An edge must run at least this share of the searched square's side. */
  minLength: 0.3,
  /** And this share of its stretch must be covered by pixels on it. */
  minCover: 0.5,
};

/** A grey picture, row by row from the top, one value (0–255) per pixel. */
export interface GreyImage {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** An edge found: its two ends (shares), how much of it was seen, and how strong it was. */
export interface ImageEdge {
  a: [number, number];
  b: [number, number];
  /** Share of its stretch covered by pixels on it (0–1). */
  cover: number;
  /** Mean gradient along it (grey levels per pixel). */
  strength: number;
}

/** Grey values of an RGBA picture (Rec. 601 weights). */
export function toGrey(rgba: ArrayLike<number>, width: number, height: number): GreyImage {
  const data = new Uint8ClampedArray(width * height);
  for (let i = 0; i < width * height; i++) {
    data[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  return { data, width, height };
}

interface Strong {
  x: number;
  y: number;
  /** Gradient direction (radians, the line's normal) and size. */
  angle: number;
  size: number;
}

/** The straight edge nearest the point `at` (shares), or null when none stands out. */
export function findEdge(image: GreyImage, at: readonly [number, number], cfg = EDGES): ImageEdge | null {
  const { data, width, height } = image;
  const cx = at[0] * width;
  const cy = at[1] * height;
  const r = Math.max(4, Math.round(cfg.radius * width));
  const x0 = Math.max(1, Math.round(cx - r));
  const x1 = Math.min(width - 2, Math.round(cx + r));
  const y0 = Math.max(1, Math.round(cy - r));
  const y1 = Math.min(height - 2, Math.round(cy + r));
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;

  // Gradients in the window (Sobel).
  const px = (x: number, y: number) => data[y * width + x];
  const all: Strong[] = [];
  let strongest = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const gx =
        px(x + 1, y - 1) + 2 * px(x + 1, y) + px(x + 1, y + 1) - px(x - 1, y - 1) - 2 * px(x - 1, y) - px(x - 1, y + 1);
      const gy =
        px(x - 1, y + 1) + 2 * px(x, y + 1) + px(x + 1, y + 1) - px(x - 1, y - 1) - 2 * px(x, y - 1) - px(x + 1, y - 1);
      const size = Math.hypot(gx, gy) / 8;
      if (size < cfg.minGradient) continue;
      strongest = Math.max(strongest, size);
      all.push({ x, y, angle: Math.atan2(gy, gx), size });
    }
  }
  const strong = all.filter((p) => p.size >= cfg.strongShare * strongest);
  if (strong.length < 4) return null;

  // Votes: a line is its normal's angle θ (0–180°) and its distance ρ from the point.
  const step = (cfg.angleStepDeg * Math.PI) / 180;
  const bins = Math.round(Math.PI / step);
  const rhoBins = 2 * Math.ceil(r * Math.SQRT2) + 1;
  const votes = new Float64Array(bins * rhoBins);
  const spread = Math.round(cfg.voteSpreadDeg / cfg.angleStepDeg);
  for (const p of strong) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    // Nearer the point counts more: the edge nearest the aim wins.
    const weight = p.size * Math.exp(-(dx * dx + dy * dy) / (2 * (0.6 * r) ** 2));
    const base = Math.round((((p.angle % Math.PI) + Math.PI) % Math.PI) / step);
    for (let k = -spread; k <= spread; k++) {
      const bin = (((base + k) % bins) + bins) % bins;
      const theta = bin * step;
      const rho = Math.round(dx * Math.cos(theta) + dy * Math.sin(theta)) + (rhoBins >> 1);
      if (rho >= 0 && rho < rhoBins) votes[bin * rhoBins + rho] += weight;
    }
  }
  let best = 0;
  for (let i = 1; i < votes.length; i++) if (votes[i] > votes[best]) best = i;
  if (!(votes[best] > 0)) return null;
  const theta = Math.floor(best / rhoBins) * step;
  const rho = (best % rhoBins) - (rhoBins >> 1);

  // The pixels on that line, then the line refitted to them.
  const n0: [number, number] = [Math.cos(theta), Math.sin(theta)];
  const agree = Math.cos((cfg.onLineDeg * Math.PI) / 180);
  const near = (n: [number, number], c: number) =>
    strong.filter(
      (p) =>
        Math.abs((p.x - cx) * n[0] + (p.y - cy) * n[1] - c) <= cfg.onLinePx &&
        Math.abs(Math.cos(p.angle) * n[0] + Math.sin(p.angle) * n[1]) >= agree,
    );
  let on = near(n0, rho);
  if (on.length < 4) return null;
  const fit = fitLine(on);
  on = near(fit.normal, (fit.at[0] - cx) * fit.normal[0] + (fit.at[1] - cy) * fit.normal[1]);
  if (on.length < 4) return null;
  const { at: mid, normal } = fitLine(on);
  const dir: [number, number] = [-normal[1], normal[0]];

  // The longest unbroken run along it, through the part nearest the point.
  const along = on.map((p) => (p.x - mid[0]) * dir[0] + (p.y - mid[1]) * dir[1]).sort((a, b) => a - b);
  const aim = (cx - mid[0]) * dir[0] + (cy - mid[1]) * dir[1];
  const runs: [number, number][] = [];
  let start = along[0];
  for (let i = 1; i <= along.length; i++) {
    if (i === along.length || along[i] - along[i - 1] > cfg.maxGapPx) {
      runs.push([start, along[i - 1]]);
      if (i < along.length) start = along[i];
    }
  }
  const run = runs.reduce((bestRun, cur) => {
    const gapTo = (q: [number, number]) => (aim < q[0] ? q[0] - aim : aim > q[1] ? aim - q[1] : 0);
    const score = (q: [number, number]) => q[1] - q[0] - gapTo(q);
    return score(cur) > score(bestRun) ? cur : bestRun;
  });
  const length = run[1] - run[0];
  if (length < cfg.minLength * 2 * r) return null;
  const inside = on.filter((p) => {
    const s = (p.x - mid[0]) * dir[0] + (p.y - mid[1]) * dir[1];
    return s >= run[0] - 0.5 && s <= run[1] + 0.5;
  });
  const cover = Math.min(1, inside.length / (length + 1));
  if (cover < cfg.minCover) return null;
  const end = (s: number): [number, number] => [(mid[0] + s * dir[0]) / width, (mid[1] + s * dir[1]) / height];
  return {
    a: end(run[0]),
    b: end(run[1]),
    cover,
    strength: inside.reduce((sum, p) => sum + p.size, 0) / inside.length,
  };
}

/** The line through some pixels with the least spread across it, weighted by gradient: its middle and normal. */
function fitLine(points: readonly Strong[]): { at: [number, number]; normal: [number, number] } {
  const w = points.reduce((s, p) => s + p.size, 0);
  const mx = points.reduce((s, p) => s + p.size * p.x, 0) / w;
  const my = points.reduce((s, p) => s + p.size * p.y, 0) / w;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    sxx += p.size * (p.x - mx) ** 2;
    sxy += p.size * (p.x - mx) * (p.y - my);
    syy += p.size * (p.y - my) ** 2;
  }
  const angle = Math.atan2(2 * sxy, sxx - syy) / 2;
  return { at: [mx, my], normal: [-Math.sin(angle), Math.cos(angle)] };
}

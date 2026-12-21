import type { OpeningKind } from './model-format';
import { wallFrame, type SurfaceImage, type WallRect } from './room-texture';

/**
 * Doors and windows in a wall, for processing a room on the phone. Pure.
 *
 * Two kinds of evidence are put together on the wall's own picture (`room-texture.ts`):
 *
 * - Geometry. Points that lie beyond the wall, seen from a camera in the room, were seen through
 *   a hole in it: an open door or a window (glass shows what is behind it). Their rays cross the
 *   wall there (`through`). Points on the wall's plane say it is solid there (`solid`): a
 *   picture hanging on a wall is solid, a window is not.
 * - The picture. A door or a window is a rectangle with strong straight edges (frames) whose
 *   inside looks different from the wall round it.
 *
 * Candidate edges are the strongest vertical and horizontal lines of the picture, plus the edges
 * of patches seen through; every rectangle they make that has a door's or a window's size and
 * place is scored, and the best that do not overlap are kept, each with how sure it is.
 *
 * Sizes [ESTIMATED from common building practice]: doors 0.6–1.9 m wide and 1.8–2.5 m tall,
 * standing on the floor; windows 0.35–3 m wide and 0.35–2.2 m tall, at least 0.2 m above it.
 */

/** Evidence grids over a wall (`cell` meters per cell, row 0 at the bottom), counts of points. */
export interface WallEvidence {
  cell: number;
  ns: number;
  ny: number;
  /** Points on the wall's plane. */
  solid: Float32Array;
  /** Rays to points beyond the wall crossing it. */
  through: Float32Array;
  /** Points standing in front of it (furniture), where they are along it and how high. */
  front: Float32Array;
}

export interface FoundOpening {
  kind: OpeningKind;
  /** From the wall's `a` end, meters. */
  offset: number;
  width: number;
  bottom: number;
  /** To its highest point: for a round top, the crown. */
  height: number;
  /** Arches marked by the user with a round top: the crown's rise over the springing line, meters. */
  rise?: number;
  confidence: number;
}

export const OPENINGS = {
  cell: 0.05,
  /** Points this close to the wall's plane are on it, meters. */
  onWall: 0.06,
  /** Points at least this far beyond it were seen through it. */
  beyond: 0.12,
  /** Points this far in front of it (meters) are something standing before it. */
  frontNear: 0.12,
  frontFar: 0.9,
  door: { minWidth: 0.6, maxWidth: 1.9, minHeight: 1.8, maxHeight: 2.5 },
  window: { minWidth: 0.35, maxWidth: 3, minHeight: 0.35, maxHeight: 2.2, minBottom: 0.2 },
  /** Least score to keep a candidate, and share of a window's cells seen through to call it open. */
  minScore: 0.5,
  minThrough: 0.15,
  /** Candidate lines per direction. */
  columns: 24,
  rows: 16,
  /** Most openings kept per wall. */
  maxPerWall: 6,
} as const;

/** Points on, and seen through, a wall. Points and their cameras are in the model frame (x y z). */
export function wallEvidence(
  wall: WallRect,
  points: Float32Array,
  origins: Float32Array,
  cell = OPENINGS.cell,
): WallEvidence {
  const { d, length, inward } = wallFrame(wall);
  const ns = Math.max(1, Math.ceil(length / cell));
  const ny = Math.max(1, Math.ceil(wall.height / cell));
  const solid = new Float32Array(ns * ny);
  const through = new Float32Array(ns * ny);
  const front = new Float32Array(ns * ny);
  const at = (s: number, y: number) => {
    if (s < 0 || s >= length || y < 0 || y >= wall.height) return -1;
    return Math.floor(y / cell) * ns + Math.floor(s / cell);
  };
  for (let i = 0; i < points.length; i += 3) {
    const px = points[i] - wall.a[0];
    const pz = points[i + 2] - wall.a[1];
    const depth = px * inward[0] + pz * inward[1];
    const s = px * d[0] + pz * d[1];
    if (Math.abs(depth) <= OPENINGS.onWall) {
      const c = at(s, points[i + 1]);
      if (c >= 0) solid[c]++;
      continue;
    }
    if (depth >= OPENINGS.frontNear && depth <= OPENINGS.frontFar) {
      const c = at(s, points[i + 1]);
      if (c >= 0) front[c]++;
      continue;
    }
    if (depth > -OPENINGS.beyond) continue;
    const ox = origins[i] - wall.a[0];
    const oz = origins[i + 2] - wall.a[1];
    const from = ox * inward[0] + oz * inward[1];
    if (from < 0.05) continue;
    const t = from / (from - depth);
    const cs = (ox + t * (px - ox)) * d[0] + (oz + t * (pz - oz)) * d[1];
    const cy = origins[i + 1] + t * (points[i + 1] - origins[i + 1]);
    const c = at(cs, cy);
    if (c >= 0) through[c]++;
  }
  return { cell, ns, ny, solid, through, front };
}

/** Summed-area table of a grid (one more row and column of zeros). */
function integral(values: ArrayLike<number>, w: number, h: number): Float64Array {
  const out = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += values[y * w + x];
      out[(y + 1) * (w + 1) + x + 1] = out[y * (w + 1) + x + 1] + row;
    }
  }
  return out;
}

/** Sum over [x0, x1) × [y0, y1) of a summed-area table. */
function boxSum(t: Float64Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  const W = w + 1;
  return t[y1 * W + x1] - t[y0 * W + x1] - t[y1 * W + x0] + t[y0 * W + x0];
}

/** Local maxima of a profile, strongest first, at least `gap` apart. */
function topPeaks(profile: Float64Array, count: number, gap: number): number[] {
  const peaks: number[] = [];
  for (let i = 1; i < profile.length - 1; i++) {
    if (profile[i] >= profile[i - 1] && profile[i] > profile[i + 1]) peaks.push(i);
  }
  peaks.sort((a, b) => profile[b] - profile[a]);
  const kept: number[] = [];
  for (const p of peaks) {
    if (kept.length >= count) break;
    if (kept.every((k) => Math.abs(k - p) >= gap)) kept.push(p);
  }
  return kept;
}

/** The wall picture's edges: vertical (`gx`) and horizontal (`gy`) strength in units of the wall's typical. */
export function edgeMaps(image: SurfaceImage): { gx: Float32Array; gy: Float32Array; luma: Float32Array } {
  const { width: w, height: h, data } = image;
  const raw = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) raw[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  // A light blur, so texture noise counts less than long edges.
  const luma = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          sum += raw[yy * w + xx];
          n++;
        }
      }
      luma[y * w + x] = sum / n;
    }
  }
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      gx[y * w + x] = Math.abs(luma[y * w + x + 1] - luma[y * w + x - 1]);
      gy[y * w + x] = Math.abs(luma[(y + 1) * w + x] - luma[(y - 1) * w + x]);
    }
  }
  const all = Float32Array.from([...gx, ...gy]).sort();
  const typical = Math.max(2, all[Math.floor(all.length * 0.6)]);
  // Spread each edge one pixel across, so a frame a pixel off a candidate line still counts.
  const spread = (g: Float32Array, horizontal: boolean) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let m = g[y * w + x];
        if (horizontal) {
          if (x > 0) m = Math.max(m, g[y * w + x - 1]);
          if (x < w - 1) m = Math.max(m, g[y * w + x + 1]);
        } else {
          if (y > 0) m = Math.max(m, g[(y - 1) * w + x]);
          if (y < h - 1) m = Math.max(m, g[(y + 1) * w + x]);
        }
        out[y * w + x] = Math.min(6, m / typical);
      }
    }
    return out;
  };
  return { gx: spread(gx, true), gy: spread(gy, false), luma };
}

interface Rect {
  /** Pixel columns of the left and right edges, rows of the top and bottom edges (row 0 at the top). */
  i1: number;
  i2: number;
  j1: number;
  j2: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Finds the doors and windows of one wall from its picture and evidence. */
export function findOpenings(wall: WallRect, image: SurfaceImage, evidence: WallEvidence): FoundOpening[] {
  const { width: w, height: h, texel } = image;
  if (w < 10 || h < 10) return [];
  const { gx, gy } = edgeMaps(image);
  // Edge strength along columns (gx summed down each column) and along rows (gy across each row).
  const colSum = new Float64Array((h + 1) * w);
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) colSum[(y + 1) * w + x] = colSum[y * w + x] + gx[y * w + x];
  const rowSum = new Float64Array(h * (w + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) rowSum[y * (w + 1) + x + 1] = rowSum[y * (w + 1) + x] + gy[y * w + x];
  const colMean = (x: number, y0: number, y1: number) =>
    (colSum[(y1 + 1) * w + x] - colSum[y0 * w + x]) / (y1 - y0 + 1);
  const rowMean = (y: number, x0: number, x1: number) =>
    (rowSum[y * (w + 1) + x1 + 1] - rowSum[y * (w + 1) + x0]) / (x1 - x0 + 1);
  const rgb = [0, 1, 2].map((c) =>
    integral(
      Array.from({ length: w * h }, (_, i) => image.data[i * 4 + c]),
      w,
      h,
    ),
  );
  const { cell, ns, ny } = evidence;
  // A cell is seen through when two rays or more cross it there and fewer points lie on it.
  const throughT = integral(
    Array.from(evidence.through, (v, i) => (v >= 2 && v > evidence.solid[i] ? 1 : 0)),
    ns,
    ny,
  );
  const solidT = integral(
    Array.from(evidence.solid, (v) => (v > 0 ? 1 : 0)),
    ns,
    ny,
  );
  const frontT = integral(
    Array.from(evidence.front, (v) => (v > 0 ? 1 : 0)),
    ns,
    ny,
  );

  // Candidate lines: the strongest local runs (80 cm of a column, 60 cm of a row) …
  const runX = Math.min(h - 1, Math.round(0.8 / texel));
  const runY = Math.min(w - 1, Math.round(0.6 / texel));
  const colProfile = new Float64Array(w);
  for (let x = 1; x < w - 1; x++) {
    for (let y = 0; y + runX < h; y += 2) colProfile[x] = Math.max(colProfile[x], colMean(x, y, y + runX));
  }
  const rowProfile = new Float64Array(h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 0; x + runY < w; x += 2) rowProfile[y] = Math.max(rowProfile[y], rowMean(y, x, x + runY));
  }
  const gap = Math.max(2, Math.round(0.06 / texel));
  const columns = new Set(topPeaks(colProfile, OPENINGS.columns, gap));
  const rows = new Set(topPeaks(rowProfile, OPENINGS.rows, gap));
  // … and the edges of the patches seen through the wall.
  for (const box of throughPatches(evidence)) {
    const toCol = (s: number) => Math.min(w - 2, Math.max(1, Math.round(s / texel)));
    const toRow = (y: number) => Math.min(h - 2, Math.max(1, Math.round((wall.height - y) / texel)));
    columns.add(toCol(box.s0));
    columns.add(toCol(box.s1));
    rows.add(toRow(box.y1));
    if (box.y0 > 0.15) rows.add(toRow(box.y0));
  }
  const cols = [...columns].sort((a, b) => a - b);
  const rws = [...rows].sort((a, b) => a - b);

  /** Mean color over [x0, x1) × [y0, y1), clipped to the picture; null when empty. */
  const meanColor = (x0: number, y0: number, x1: number, y1: number) => {
    [x0, x1] = [Math.max(0, x0), Math.min(w, x1)];
    [y0, y1] = [Math.max(0, y0), Math.min(h, y1)];
    const area = (x1 - x0) * (y1 - y0);
    return area > 0 ? rgb.map((t) => boxSum(t, w, x0, y0, x1, y1) / area) : null;
  };
  const distance = (a: number[] | null, b: number[] | null) =>
    a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0;
  const strip = Math.max(2, Math.round(0.06 / texel));
  /**
   * How much a side of the rectangle stands out: the color difference between thin strips just
   * inside and just outside it, along its whole length. A frame between a wall and a hole (or a
   * door leaf) differs all along; a line of the wall's own pattern does not.
   */
  const sideContrast = (r: Rect, side: 'left' | 'right' | 'top' | 'bottom') => {
    const g = 1; // a pixel's gap either side of the line
    if (side === 'left')
      return distance(
        meanColor(r.i1 + g, r.j1, r.i1 + g + strip, r.j2),
        meanColor(r.i1 - g - strip, r.j1, r.i1 - g, r.j2),
      );
    if (side === 'right')
      return distance(
        meanColor(r.i2 - g - strip, r.j1, r.i2 - g, r.j2),
        meanColor(r.i2 + g, r.j1, r.i2 + g + strip, r.j2),
      );
    if (side === 'top')
      return distance(
        meanColor(r.i1, r.j1 + g, r.i2, r.j1 + g + strip),
        meanColor(r.i1, r.j1 - g - strip, r.i2, r.j1 - g),
      );
    return distance(
      meanColor(r.i1, r.j2 - g - strip, r.i2, r.j2 - g),
      meanColor(r.i1, r.j2 + g, r.i2, r.j2 + g + strip),
    );
  };
  const sidesOf = (door: boolean) =>
    door ? (['left', 'right', 'top'] as const) : (['left', 'right', 'top', 'bottom'] as const);

  const evaluate = (r: Rect, door: boolean) => {
    const sides = sidesOf(door);
    const contrasts = sides.map((side) => sideContrast(r, side));
    const lines = [colMean(r.i1, r.j1, r.j2), colMean(r.i2, r.j1, r.j2), rowMean(r.j1, r.i1, r.i2)];
    if (!door) lines.push(rowMean(r.j2, r.i1, r.i2));
    const edge = (lines.reduce((a, b) => a + b, 0) / lines.length + Math.min(...lines)) / 2;
    // The weakest side counts most: a rectangle with a side inside a window is not the window.
    const contrast = 0.25 * (contrasts.reduce((a, b) => a + b, 0) / contrasts.length) + 0.75 * Math.min(...contrasts);
    // Strong when its sides stand out in color, or (a white door in a white wall) as lines.
    const strength = Math.max(
      contrast / (contrast + 20),
      (0.8 * Math.max(0, edge - 1)) / (Math.max(0, edge - 1) + 1.5),
    );
    const m = Math.max(1, Math.round(0.06 / texel));
    const ring = Math.max(2, Math.round(0.16 / texel));
    const inner = meanColor(r.i1 + m, r.j1 + m, r.i2 - m, r.j2 - (door ? 0 : m));
    if (!inner) return null;
    const lumaOf = (c: number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const around = [
      meanColor(r.i1 - ring, r.j1, r.i1, r.j2),
      meanColor(r.i2, r.j1, r.i2 + ring, r.j2),
      meanColor(r.i1, r.j1 - ring, r.i2, r.j1),
    ].filter((c): c is number[] => c !== null);
    const brighter = around.length ? lumaOf(inner) - Math.max(...around.map(lumaOf)) : 0;
    // Below a window the wall goes on: the strip under it looks like the wall beside it.
    const sideWall = [around[0], around[1]].filter(Boolean);
    const under = door ? null : meanColor(r.i1, r.j2 + 1, r.i2, r.j2 + 1 + ring);
    const wallBeside = sideWall.length === 2 ? distance(sideWall[0], sideWall[1]) : 0;
    const unlikeWall = under && sideWall.length ? Math.min(...sideWall.map((c) => distance(under, c))) - wallBeside : 0;
    // Geometry inside, on the 5 cm grid (row 0 at the floor there).
    const s0 = Math.floor(((r.i1 + m) * texel) / cell);
    const s1 = Math.max(s0 + 1, Math.ceil(((r.i2 - m) * texel) / cell));
    const y0 = Math.floor(((h - (r.j2 - (door ? 0 : m))) * texel) / cell);
    const y1 = Math.max(y0 + 1, Math.ceil(((h - (r.j1 + m)) * texel) / cell));
    const clampS = (v: number) => Math.min(ns, Math.max(0, v));
    const clampY = (v: number) => Math.min(ny, Math.max(0, v));
    const cells = Math.max(1, (clampS(s1) - clampS(s0)) * (clampY(y1) - clampY(y0)));
    const through = boxSum(throughT, ns, clampS(s0), clampY(y0), clampS(s1), clampY(y1)) / cells;
    const solid = boxSum(solidT, ns, clampS(s0), clampY(y0), clampS(s1), clampY(y1)) / cells;
    const front = boxSum(frontT, ns, clampS(s0), clampY(y0), clampS(s1), clampY(y1)) / cells;
    // Seen through just below it too: the hole goes on down (a door), it is no window.
    const below = Math.max(1, Math.round(0.25 / cell));
    const b0 = clampY(y0 - below);
    const throughBelow =
      y0 > b0
        ? boxSum(throughT, ns, clampS(s0), b0, clampS(s1), y0) / Math.max(1, (clampS(s1) - clampS(s0)) * (y0 - b0))
        : 0;
    // What lies between its bottom and the floor: like its inside rather than like the wall beside
    // it, the opening goes on down to the floor, so it is a door seen in part.
    let continuesDown = false;
    if (!door && r.j2 + 2 < h) {
      const below = meanColor(r.i1 + m, r.j2 + 2, r.i2 - m, h);
      const besideBelow = [meanColor(r.i1 - ring, r.j2 + 2, r.i1, h), meanColor(r.i2, r.j2 + 2, r.i2 + ring, h)].filter(
        (c): c is number[] => c !== null,
      );
      if (below && besideBelow.length) {
        const fromWall = Math.min(...besideBelow.map((c) => distance(below, c)));
        continuesDown = fromWall > 30 && distance(below, inner) < fromWall;
      }
    }
    return { strength, through, solid, front, brighter, throughBelow, unlikeWall, continuesDown };
  };

  /** A door's or a window's score (0–1), or null when it is neither. */
  const scoreOf = (r: Rect, kind: OpeningKind) => {
    const e = evaluate(r, kind === 'door');
    if (!e) return null;
    const seenThrough = e.through / (e.through + 0.1);
    if (kind === 'door') {
      // Furniture against the wall (a wardrobe) also stands on the floor and is door-sized, but
      // its points stand in front of the wall, not on it.
      const free = 1 - clamp01(e.front / 0.3);
      return Math.max(0.6 * e.strength + 0.4 * seenThrough, 0.8 * e.strength) * free;
    }
    // A window is seen through, or at least is no solid surface and is brighter (daylight); a
    // picture on the wall is neither.
    if (e.throughBelow > Math.max(OPENINGS.minThrough, 0.5 * e.through) || e.continuesDown) return null;
    const open = e.through >= OPENINGS.minThrough;
    const daylight = e.solid < 0.1 && e.brighter > 25;
    if (!open && !daylight) return null;
    // Something else under it (the floor beyond a door, a radiator) makes it less likely a window.
    const wallUnder = e.unlikeWall > 25 ? 0.6 : 1;
    return (0.6 * e.strength + 0.4 * (open ? seenThrough : 0.5)) * wallUnder;
  };

  const candidates: { rect: Rect; kind: OpeningKind; score: number }[] = [];
  const H = wall.height;
  const metersX = (a: number, b: number) => (b - a) * texel;
  const offer = (rect: Rect, kind: OpeningKind) => {
    const score = scoreOf(rect, kind);
    if (score != null && score >= OPENINGS.minScore) candidates.push({ rect, kind, score });
  };
  // Doors: two columns and a top row; they stand on the floor.
  const floorRow = h - 1;
  for (let a = 0; a < cols.length; a++) {
    for (let b = a + 1; b < cols.length; b++) {
      const width = metersX(cols[a], cols[b]);
      if (width < OPENINGS.window.minWidth) continue;
      if (width > OPENINGS.window.maxWidth) break;
      for (const top of rws) {
        const height = H - top * texel;
        if (width < OPENINGS.door.minWidth || width > OPENINGS.door.maxWidth) break;
        if (height < OPENINGS.door.minHeight || height > OPENINGS.door.maxHeight) continue;
        offer({ i1: cols[a], i2: cols[b], j1: top, j2: floorRow }, 'door');
      }
      // Windows: two columns, a top and a bottom row, off the floor.
      for (let t = 0; t < rws.length; t++) {
        for (let u = t + 1; u < rws.length; u++) {
          const height = (rws[u] - rws[t]) * texel;
          const bottom = H - rws[u] * texel;
          if (height < OPENINGS.window.minHeight || height > OPENINGS.window.maxHeight) continue;
          if (bottom < OPENINGS.window.minBottom) continue;
          offer({ i1: cols[a], i2: cols[b], j1: rws[t], j2: rws[u] }, 'window');
        }
      }
    }
  }
  // The best candidates that do not overlap.
  candidates.sort((x, y) => y.score - x.score);
  const kept: typeof candidates = [];
  const area = (r: Rect) => (r.i2 - r.i1) * (r.j2 - r.j1);
  for (const c of candidates) {
    if (kept.length >= OPENINGS.maxPerWall) break;
    const clash = kept.some((k) => {
      const ix = Math.max(0, Math.min(k.rect.i2, c.rect.i2) - Math.max(k.rect.i1, c.rect.i1));
      const iy = Math.max(0, Math.min(k.rect.j2, c.rect.j2) - Math.max(k.rect.j1, c.rect.j1));
      return ix * iy > 0.1 * Math.min(area(k.rect), area(c.rect));
    });
    if (!clash) kept.push(c);
  }
  // Each side moved a few pixels to where it stands out most.
  const reach = Math.max(2, Math.round(0.08 / texel));
  for (const k of kept) {
    for (const side of sidesOf(k.kind === 'door')) {
      const key = side === 'left' ? 'i1' : side === 'right' ? 'i2' : side === 'top' ? 'j1' : 'j2';
      const limit = key[0] === 'i' ? w - strip - 2 : h - strip - 2;
      let best = { at: k.rect[key], value: sideContrast(k.rect, side) };
      for (let dv = -reach; dv <= reach; dv++) {
        const at = k.rect[key] + dv;
        if (at < strip + 2 || at > limit) continue;
        const value = sideContrast({ ...k.rect, [key]: at }, side);
        if (value > best.value) best = { at, value };
      }
      k.rect = { ...k.rect, [key]: best.at };
    }
  }
  return kept
    .map(({ rect, kind, score }) => {
      // A side at column i is the line between pixels i − 1 and i (see `sideContrast`).
      const offset = rect.i1 * texel;
      const top = H - rect.j1 * texel;
      const bottom = kind === 'door' ? 0 : H - rect.j2 * texel;
      const round = (v: number) => Math.round(v * 1000) / 1000;
      return {
        kind,
        offset: round(offset),
        width: round((rect.i2 - rect.i1) * texel),
        bottom: round(bottom),
        height: round(top - bottom),
        confidence: Math.round(score * 100) / 100,
      };
    })
    .sort((a, b) => a.offset - b.offset);
}

/** Patches of the wall seen through (connected cells), as rectangles in meters (y up from the floor). */
export function throughPatches(evidence: WallEvidence): { s0: number; s1: number; y0: number; y1: number }[] {
  const { ns, ny, cell, through } = evidence;
  const seen = new Uint8Array(ns * ny);
  const out: { s0: number; s1: number; y0: number; y1: number }[] = [];
  for (let start = 0; start < ns * ny; start++) {
    if (!through[start] || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let [a0, a1, b0, b1, count] = [ns, -1, ny, -1, 0];
    while (queue.length) {
      const c = queue.pop()!;
      const i = c % ns;
      const j = Math.floor(c / ns);
      [a0, a1, b0, b1] = [Math.min(a0, i), Math.max(a1, i), Math.min(b0, j), Math.max(b1, j)];
      count++;
      // Neighbours up to two cells away: rays through a window are sparse.
      for (let dj = -2; dj <= 2; dj++) {
        for (let di = -2; di <= 2; di++) {
          const ni = i + di;
          const nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= ns || nj >= ny) continue;
          const n = nj * ns + ni;
          if (through[n] && !seen[n]) {
            seen[n] = 1;
            queue.push(n);
          }
        }
      }
    }
    if (count >= 4) out.push({ s0: a0 * cell, s1: (a1 + 1) * cell, y0: b0 * cell, y1: (b1 + 1) * cell });
  }
  return out;
}

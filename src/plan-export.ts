import { openingEnds, signedArea, wallLengths, type FloorPlan, type Opening, type Vec2 } from './floor-plan';

/**
 * A floor plan as files for other tools: SVG (for the screen, a browser or a drawing program)
 * and DXF (for CAD programs such as LibreCAD, FreeCAD or AutoCAD). Both draw the walls with gaps
 * where the doors, windows and arches are, a door's swing, an arch as a dashed line across its
 * gap (it is over the cut, as plans draw what is above it), and each wall's length. A floor's
 * plan draws several rooms at once (`plansSvg`, `plansDxf`), each with its name, and each
 * wall's length inside its own room so two rooms sharing a wall do not write over each other.
 * A room under a translucent roof (a covered patio) is hatched across, as plans mark a roof that
 * lets the light in. A room's columns (`plan-columns.ts`) are filled like the walls they are part
 * of. Pure: the caller gives any text in the user's language.
 */

/** A room in a drawing of several: its plan (already placed on the floor) and its name. */
export interface PlanPart {
  plan: FloorPlan;
  label?: string;
}

/** Where to write a room's name: the middle of its outline, or its deepest inside point when the middle falls outside (an L or a U). */
export function labelPoint(corners: readonly Vec2[]): Vec2 {
  const area = signedArea(corners);
  const mean: Vec2 = [
    corners.reduce((s, p) => s + p[0], 0) / corners.length,
    corners.reduce((s, p) => s + p[1], 0) / corners.length,
  ];
  if (Math.abs(area) < 1e-9) return mean;
  let [cx, cy] = [0, 0];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length];
    const f = a[0] * b[1] - b[0] * a[1];
    cx += (a[0] + b[0]) * f;
    cy += (a[1] + b[1]) * f;
  });
  const c: Vec2 = [cx / (6 * area), cy / (6 * area)];
  return inPolygon(c, corners) ? c : (deepestPoint(corners) ?? mean);
}

/**
 * The turn (degrees, clockwise on the plan, whose y runs down) that lays text along the wall
 * a–b, never upside down: from −90° (an upright wall, read from the bottom up, as drawings do)
 * up to 90°.
 */
export function readableAngle(a: Vec2, b: Vec2): number {
  let deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  if (deg >= 90) deg -= 180;
  else if (deg < -90) deg += 180;
  return Math.round(deg * 100) / 100 || 0;
}

/** Even-odd test: whether a point lies inside a polygon. */
function inPolygon([x, y]: Vec2, corners: readonly Vec2[]): boolean {
  let hit = false;
  for (let k = 0, m = corners.length - 1; k < corners.length; m = k++) {
    const [xk, yk] = corners[k];
    const [xm, ym] = corners[m];
    if (yk > y !== ym > y && x < ((xm - xk) * (y - yk)) / (ym - yk) + xk) hit = !hit;
  }
  return hit;
}

/** Distance from a point to the segment a–b. */
function segmentDistance([x, y]: Vec2, [ax, ay]: Vec2, [bx, by]: Vec2): number {
  const [dx, dy] = [bx - ax, by - ay];
  const len2 = dx * dx + dy * dy;
  const s = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
  return Math.hypot(x - (ax + s * dx), y - (ay + s * dy));
}

/** Cells per side of the grid searched for the deepest point of an outline. */
const LABEL_GRID = 32;

/**
 * The point of a grid over the outline that lies inside it and farthest from
 * its walls: where a name fits in an L or a U, whose centroid falls outside.
 */
function deepestPoint(corners: readonly Vec2[]): Vec2 | undefined {
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
  let best: Vec2 | undefined;
  let depth = -1;
  for (let i = 0; i < LABEL_GRID; i++) {
    for (let j = 0; j < LABEL_GRID; j++) {
      const p: Vec2 = [x0 + ((i + 0.5) * w) / LABEL_GRID, y0 + ((j + 0.5) * h) / LABEL_GRID];
      if (!inPolygon(p, corners)) continue;
      const d = Math.min(...corners.map((a, k) => segmentDistance(p, a, corners[(k + 1) % corners.length])));
      if (d > depth) [best, depth] = [p, d];
    }
  }
  return best;
}

/** A piece of wall between two points of the plan (meters). */
export type Segment = [Vec2, Vec2];

/** How far apart the hatch lines of a translucent roof are (meters). */
export const ROOF_HATCH_M = 0.3;

/**
 * Lines at 45° across the inside of an outline, `spacingM` apart: a translucent roof's hatch.
 * Each line is cut where it leaves and enters the outline, so an L-shaped room is hatched only
 * inside.
 */
export function hatchLines(corners: readonly Vec2[], spacingM = ROOF_HATCH_M): Segment[] {
  const r = Math.SQRT1_2;
  // Lines run along (r, r); each is the points at one level across them, along (−r, r).
  const across = (p: Vec2) => -p[0] * r + p[1] * r;
  const along = (p: Vec2) => p[0] * r + p[1] * r;
  const levels = corners.map(across);
  const [low, high] = [Math.min(...levels), Math.max(...levels)];
  const out: Segment[] = [];
  for (let c = Math.ceil(low / spacingM) * spacingM; c <= high; c += spacingM) {
    const hits: Vec2[] = [];
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % corners.length];
      const [sa, sb] = [across(a) - c, across(b) - c];
      // Half-open, so a line through a corner counts it once.
      if (sa < 0 === sb < 0) return;
      const k = sa / (sa - sb);
      hits.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
    });
    hits.sort((p, q) => along(p) - along(q));
    for (let i = 0; i + 1 < hits.length; i += 2) out.push([hits[i], hits[i + 1]]);
  }
  return out;
}

/** The walls with the doors and windows cut out: what is drawn as solid wall. */
export function wallPieces(plan: FloorPlan): Segment[] {
  const { corners } = plan;
  return wallLengths(corners).flatMap((length, wall) => {
    const a = corners[wall];
    const b = corners[(wall + 1) % corners.length];
    const at = (m: number): Vec2 => {
      const k = length > 0 ? m / length : 0;
      return [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])];
    };
    const gaps = plan.openings
      .filter((o) => o.wall === wall)
      .map((o) => [Math.max(0, o.fromM), Math.min(length, o.toM)] as const)
      .filter(([from, to]) => to > from)
      .sort((p, q) => p[0] - q[0]);
    const pieces: Segment[] = [];
    let start = 0;
    for (const [from, to] of gaps) {
      if (from > start) pieces.push([at(start), at(from)]);
      start = Math.max(start, to);
    }
    if (start < length) pieces.push([at(start), at(length)]);
    return pieces;
  });
}

/** The unit vector from a wall into the room, for wall `wall` of the plan. */
export function inward(plan: FloorPlan, wall: number): Vec2 {
  const { corners } = plan;
  const a = corners[wall];
  const b = corners[(wall + 1) % corners.length];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const [ex, ey] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  // With a positive (shoelace) area the inside is on the left of every wall: (−ey, ex).
  return signedArea(corners) >= 0 ? [-ey, ex] : [ey, -ex];
}

/** A door's leaf when open, square to the wall, and the arc its edge sweeps (meters, plan coordinates). */
export function doorSwing(plan: FloorPlan, door: Opening): { hinge: Vec2; open: Vec2; closed: Vec2; radius: number } {
  const [hinge, closed] = openingEnds(plan.corners, door);
  const radius = Math.hypot(closed[0] - hinge[0], closed[1] - hinge[1]);
  const n = inward(plan, door.wall);
  return { hinge, closed, open: [hinge[0] + n[0] * radius, hinge[1] + n[1] * radius], radius };
}

const escapeXml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

export interface SvgOptions {
  /** The unit after each wall's length, in the user's language (e.g. "cm"). */
  unit: string;
  /** Lines of text under the plan (the room's name, its area…), in the user's language. */
  caption?: string[];
  /** Solid wall between rooms (a floor's walls between rooms, `wallsBetween`), as polygons in meters. */
  solid?: readonly (readonly Vec2[])[];
}

/** The plan as an SVG document, drawn in centimeters (1 unit = 1 cm), seen from above. */
export function planSvg(plan: FloorPlan, options: SvgOptions): string {
  return plansSvg([{ plan }], options);
}

/** Several rooms' plans (a floor) as one SVG document, each room named at its middle. */
export function plansSvg(parts: readonly PlanPart[], options: SvgOptions): string {
  const cm = (v: number) => Math.round(v * 1000) / 10;
  const many = parts.length > 1;
  // Outer walls are drawn outside the rooms: the drawing reaches to them.
  const points = [...parts.flatMap((part) => part.plan.corners), ...(options.solid ?? []).flat()];
  const xs = points.map((c) => c[0]);
  const ys = points.map((c) => c[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const size = Math.max(maxX - minX, maxY - minY, 1);
  // Text, strokes and margins grow with the room, so a hall and a cupboard both read well.
  const font = Math.max(12, Math.round(cm(size) / 22));
  const margin = font * 4;
  const caption = options.caption ?? [];
  const left = cm(minX) - margin;
  const top = cm(minY) - margin;
  const width = cm(maxX - minX) + 2 * margin;
  const height = cm(maxY - minY) + 2 * margin + caption.length * font * 1.4;
  const pt = (p: Vec2) => `${cm(p[0])} ${cm(p[1])}`;

  const each = (draw: (plan: FloorPlan) => string) => parts.map((part) => draw(part.plan)).join('');
  const walls = each((plan) =>
    wallPieces(plan)
      .map(([a, b]) => `<line x1="${cm(a[0])}" y1="${cm(a[1])}" x2="${cm(b[0])}" y2="${cm(b[1])}"/>`)
      .join(''),
  );
  const doors = each((plan) =>
    plan.openings
      .filter((o) => o.kind === 'door')
      .map((door) => {
        const { hinge, open, closed, radius } = doorSwing(plan, door);
        // Sweep from the open leaf back to the closed position, the short way round.
        const cross = (open[0] - hinge[0]) * (closed[1] - hinge[1]) - (open[1] - hinge[1]) * (closed[0] - hinge[0]);
        return `<path d="M ${pt(hinge)} L ${pt(open)} A ${cm(radius)} ${cm(radius)} 0 0 ${cross > 0 ? 1 : 0} ${pt(closed)}"/>`;
      })
      .join(''),
  );
  const windows = each((plan) =>
    plan.openings
      .filter((o) => o.kind === 'window')
      .map((w) => {
        const [a, b] = openingEnds(plan.corners, w);
        return `<line x1="${cm(a[0])}" y1="${cm(a[1])}" x2="${cm(b[0])}" y2="${cm(b[1])}"/>`;
      })
      .join(''),
  );
  const roofs = each((plan) =>
    plan.ceiling === 'translucent'
      ? hatchLines(plan.corners)
          .map(([a, b]) => `<line x1="${cm(a[0])}" y1="${cm(a[1])}" x2="${cm(b[0])}" y2="${cm(b[1])}"/>`)
          .join('')
      : '',
  );
  const columns = each((plan) =>
    (plan.columns ?? []).map((column) => `<polygon points="${column.corners.map(pt).join(' ')}"/>`).join(''),
  );
  const arches = each((plan) =>
    plan.openings
      .filter((o) => o.kind === 'arch')
      .map((arch) => {
        const [a, b] = openingEnds(plan.corners, arch);
        return `<line x1="${cm(a[0])}" y1="${cm(a[1])}" x2="${cm(b[0])}" y2="${cm(b[1])}"/>`;
      })
      .join(''),
  );
  // On a floor, rooms share walls and leave little room: each length is written smaller, inside
  // its room and along its wall, and left out where it would not fit beside the wall clear of the
  // lengths of the walls at its ends (each room's own plan still gives every length).
  const lengthFont = many ? Math.round(font * 0.75) : font;
  const labels = each((plan) =>
    wallLengths(plan.corners)
      .map((length, wall) => {
        const a = plan.corners[wall];
        const b = plan.corners[(wall + 1) % plan.corners.length];
        const n = inward(plan, wall);
        const text = `${Math.round(length * 100)} ${options.unit}`;
        // A character is about 0.6 of the font size wide.
        const textWidth = text.length * 0.6 * lengthFont;
        if (many && textWidth + 2 * lengthFont * 1.8 > cm(length)) return '';
        // Outside a lone room, at the wall's middle, clear of it: half the text's height above a
        // level wall, half its width beside an upright one. Inside a room of a floor, turned
        // along the wall, half the text's height from it.
        const clear = many ? -lengthFont * 0.9 : lengthFont * 0.9 + (Math.abs(n[0]) * textWidth) / 2;
        const at: Vec2 = [(a[0] + b[0]) / 2 - (n[0] * clear) / 100, (a[1] + b[1]) / 2 - (n[1] * clear) / 100];
        const turn = many ? readableAngle(a, b) : 0;
        const rotate = turn ? ` transform="rotate(${turn} ${cm(at[0])} ${cm(at[1])})"` : '';
        return `<text x="${cm(at[0])}" y="${cm(at[1])}"${rotate}>${escapeXml(text)}</text>`;
      })
      .join(''),
  );
  const names = parts
    .filter((part) => part.label)
    .map((part) => {
      const at = labelPoint(part.plan.corners);
      return `<text x="${cm(at[0])}" y="${cm(at[1])}">${escapeXml(part.label!)}</text>`;
    })
    .join('');
  const lines = caption
    .map(
      (line, i) =>
        `<text x="${cm(minX)}" y="${cm(maxY) + margin + font * (1 + i * 1.4)}" text-anchor="start">${escapeXml(line)}</text>`,
    )
    .join('');
  const wall = Math.max(6, font / 2);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left} ${top} ${width} ${height}" width="${Math.round(width)}" height="${Math.round(height)}" font-family="Inter, system-ui, sans-serif">`,
    `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="#fff"/>`,
    ...parts.map((part) => `<polygon points="${part.plan.corners.map(pt).join(' ')}" fill="#f2f4f7" stroke="none"/>`),
    ...(roofs ? [`<g stroke="#93c5fd" stroke-width="${Math.max(1, wall / 5)}">${roofs}</g>`] : []),
    ...(options.solid?.length
      ? [
          `<g fill="#1d2430" stroke="#1d2430" stroke-width="0.6" stroke-linejoin="round">${options.solid.map((piece) => `<polygon points="${piece.map(pt).join(' ')}"/>`).join('')}</g>`,
        ]
      : []),
    ...(columns
      ? [`<g fill="#1d2430" stroke="#1d2430" stroke-width="0.6" stroke-linejoin="round">${columns}</g>`]
      : []),
    `<g stroke="#1d2430" stroke-width="${wall}" stroke-linecap="square">${walls}</g>`,
    `<g stroke="#3b82f6" stroke-width="${wall / 3}" fill="none">${windows}</g>`,
    `<g stroke="#6b7280" stroke-width="${Math.max(1.5, wall / 5)}" fill="none">${doors}</g>`,
    `<g stroke="#6b7280" stroke-width="${Math.max(1.5, wall / 5)}" stroke-dasharray="${wall * 1.5} ${wall}" fill="none">${arches}</g>`,
    `<g font-size="${lengthFont}" fill="#1d2430" text-anchor="middle" dominant-baseline="middle">${labels}</g>`,
    ...(names
      ? [
          `<g font-size="${Math.round(font * 1.3)}" font-weight="600" fill="#1d2430" text-anchor="middle" dominant-baseline="middle">${names}</g>`,
        ]
      : []),
    `<g font-size="${font}" fill="#4b5563">${lines}</g>`,
    '</svg>',
  ].join('\n');
}

/**
 * The plan as a DXF drawing (AutoCAD R12 text format, which every CAD program reads), in meters,
 * seen from above with y up: layers WALLS, DOORS (leaf and swing), WINDOWS, ARCHES (a line across
 * the gap, dashed by its layer's DASHED line type), DIMENSIONS (each wall's length in
 * centimeters), COLUMNS (each filled, SOLID) and, under a translucent roof, ROOF (its hatch).
 */
export function planDxf(plan: FloorPlan): string {
  return plansDxf([{ plan }]);
}

/**
 * Several rooms' plans (a floor) as one DXF drawing: the same layers, each wall's length inside
 * its room, and the rooms' names on a ROOMS layer. `solid`: walls between rooms, filled (SOLID on
 * WALLS), as quadrilaterals in meters.
 */
export function plansDxf(parts: readonly PlanPart[], solid: readonly (readonly Vec2[])[] = []): string {
  const many = parts.length > 1;
  const named = parts.filter((part) => part.label);
  const out: (string | number)[] = [];
  const put = (...pairs: (string | number)[]) => out.push(...pairs);
  const n = (v: number) => (Math.round(v * 10000) / 10000).toString();
  // DXF's y points up; the plan's points down the page.
  const p = (v: Vec2): [string, string] => [n(v[0]), n(-v[1])];
  const line = (layer: string, a: Vec2, b: Vec2) => {
    const [[ax, ay], [bx, by]] = [p(a), p(b)];
    put(0, 'LINE', 8, layer, 10, ax, 20, ay, 30, 0, 11, bx, 21, by, 31, 0);
  };
  // Name, color (AutoCAD's index) and line type of each layer.
  const layers: [string, number, string][] = [
    ['WALLS', 7, 'CONTINUOUS'],
    ['DOORS', 8, 'CONTINUOUS'],
    ['WINDOWS', 5, 'CONTINUOUS'],
    ['ARCHES', 8, 'DASHED'],
    ['DIMENSIONS', 3, 'CONTINUOUS'],
    ...(parts.some((part) => part.plan.columns?.length)
      ? [['COLUMNS', 7, 'CONTINUOUS'] as [string, number, string]]
      : []),
    ...(parts.some((part) => part.plan.ceiling === 'translucent')
      ? [['ROOF', 4, 'CONTINUOUS'] as [string, number, string]]
      : []),
    ...(named.length ? [['ROOMS', 2, 'CONTINUOUS'] as [string, number, string]] : []),
  ];

  put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 6, 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES');
  // Line types: solid, and dashed (15 cm dashes, 10 cm gaps, in the drawing's meters).
  put(0, 'TABLE', 2, 'LTYPE', 70, 2);
  put(0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, '0.0');
  put(0, 'LTYPE', 2, 'DASHED', 70, 0, 3, 'Dashed __ __ __', 72, 65, 73, 2, 40, '0.25', 49, '0.15', 49, '-0.1');
  put(0, 'ENDTAB');
  put(0, 'TABLE', 2, 'LAYER', 70, layers.length);
  for (const [name, color, type] of layers) put(0, 'LAYER', 2, name, 70, 0, 62, color, 6, type);
  put(0, 'ENDTAB', 0, 'ENDSEC');

  // A filled four-cornered piece: SOLID takes its third and fourth corners crosswise.
  const fill = (layer: string, piece: readonly Vec2[]) => {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = piece.map(p);
    put(
      0,
      'SOLID',
      8,
      layer,
      10,
      x0,
      20,
      y0,
      30,
      0,
      11,
      x1,
      21,
      y1,
      31,
      0,
      12,
      x3,
      22,
      y3,
      32,
      0,
      13,
      x2,
      23,
      y2,
      33,
      0,
    );
  };

  put(0, 'SECTION', 2, 'ENTITIES');
  for (const { plan } of parts) drawPlan(plan);
  // A wall between rooms is filled, as is each column.
  for (const piece of solid.filter((q) => q.length === 4)) fill('WALLS', piece);
  for (const { plan } of parts) for (const column of plan.columns ?? []) fill('COLUMNS', column.corners);
  for (const part of named) {
    const [x, y] = p(labelPoint(part.plan.corners));
    // Middle-centered (72 = 1, 73 = 2): the second point (11, 21) is then the one that counts.
    put(0, 'TEXT', 8, 'ROOMS', 10, x, 20, y, 30, 0, 40, 0.2, 1, part.label!, 72, 1, 11, x, 21, y, 31, 0, 73, 2);
  }
  put(0, 'ENDSEC', 0, 'EOF');

  const lines: string[] = [];
  for (let i = 0; i < out.length; i += 2) lines.push(String(out[i]).padStart(3, ' '), String(out[i + 1]));
  return `${lines.join('\r\n')}\r\n`;

  function drawPlan(plan: FloorPlan) {
    for (const [a, b] of wallPieces(plan)) line('WALLS', a, b);
    if (plan.ceiling === 'translucent') for (const [a, b] of hatchLines(plan.corners)) line('ROOF', a, b);
    for (const opening of plan.openings) {
      if (opening.kind === 'window' || opening.kind === 'arch') {
        const [a, b] = openingEnds(plan.corners, opening);
        line(opening.kind === 'window' ? 'WINDOWS' : 'ARCHES', a, b);
        continue;
      }
      const { hinge, open, closed, radius } = doorSwing(plan, opening);
      line('DOORS', hinge, open);
      // Angles in DXF's frame (y up), counter-clockwise from the start to the end angle.
      const angle = (v: Vec2) => (Math.atan2(-(v[1] - hinge[1]), v[0] - hinge[0]) * 180) / Math.PI;
      let [start, end] = [angle(open), angle(closed)];
      if ((((end - start) % 360) + 360) % 360 > 180) [start, end] = [end, start];
      const [hx, hy] = p(hinge);
      put(
        0,
        'ARC',
        8,
        'DOORS',
        10,
        hx,
        20,
        hy,
        30,
        0,
        40,
        n(radius),
        50,
        n((start + 360) % 360),
        51,
        n((end + 360) % 360),
      );
    }
    const textHeight = 0.12;
    wallLengths(plan.corners).forEach((length, wall) => {
      const a = plan.corners[wall];
      const b = plan.corners[(wall + 1) % plan.corners.length];
      const inside = inward(plan, wall);
      // Outside a lone room; inside each room of a floor, where the next room does not write too,
      // turned along the wall and centred on its middle (72 = 1, 73 = 2, at 11, 21).
      const off = many ? -0.15 : 0.25;
      const at: Vec2 = [(a[0] + b[0]) / 2 - inside[0] * off, (a[1] + b[1]) / 2 - inside[1] * off];
      const [x, y] = p(at);
      const text = `${Math.round(length * 100)} cm`;
      if (!many) {
        put(0, 'TEXT', 8, 'DIMENSIONS', 10, x, 20, y, 30, 0, 40, textHeight, 1, text);
        return;
      }
      // The plan's y runs down and DXF's up, so a turn on the plan is the opposite turn in DXF.
      const turn = n((360 - readableAngle(a, b)) % 360);
      put(
        0,
        'TEXT',
        8,
        'DIMENSIONS',
        10,
        x,
        20,
        y,
        30,
        0,
        40,
        textHeight,
        1,
        text,
        50,
        turn,
        72,
        1,
        11,
        x,
        21,
        y,
        31,
        0,
        73,
        2,
      );
    });
  }
}

/** A name for the plan's files from the space's name: letters, digits, dashes and underscores. */
export function planFileName(roomName: string, extension: 'svg' | 'dxf'): string {
  const base = roomName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${base || 'plan'}-plan.${extension}`;
}

import { openingEnds, signedArea, wallLengths, type FloorPlan, type Opening, type Vec2 } from './floor-plan';

/**
 * A floor plan as files for other tools: SVG (for the screen, a browser or a drawing program)
 * and DXF (for CAD programs such as LibreCAD, FreeCAD or AutoCAD). Both draw the walls with gaps
 * where the doors, windows and arches are, a door's swing, an arch as a dashed line across its
 * gap (it is over the cut, as plans draw what is above it), and each wall's length. Pure: the
 * caller gives any text in the user's language.
 */

/** A piece of wall between two points of the plan (meters). */
export type Segment = [Vec2, Vec2];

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
}

/** The plan as an SVG document, drawn in centimeters (1 unit = 1 cm), seen from above. */
export function planSvg(plan: FloorPlan, options: SvgOptions): string {
  const cm = (v: number) => Math.round(v * 1000) / 10;
  const xs = plan.corners.map((c) => c[0]);
  const ys = plan.corners.map((c) => c[1]);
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

  const walls = wallPieces(plan)
    .map(([a, b]) => `<line x1="${cm(a[0])}" y1="${cm(a[1])}" x2="${cm(b[0])}" y2="${cm(b[1])}"/>`)
    .join('');
  const doors = plan.openings
    .filter((o) => o.kind === 'door')
    .map((door) => {
      const { hinge, open, closed, radius } = doorSwing(plan, door);
      // Sweep from the open leaf back to the closed position, the short way round.
      const cross = (open[0] - hinge[0]) * (closed[1] - hinge[1]) - (open[1] - hinge[1]) * (closed[0] - hinge[0]);
      return `<path d="M ${pt(hinge)} L ${pt(open)} A ${cm(radius)} ${cm(radius)} 0 0 ${cross > 0 ? 1 : 0} ${pt(closed)}"/>`;
    })
    .join('');
  const windows = plan.openings
    .filter((o) => o.kind === 'window')
    .map((w) => {
      const [a, b] = openingEnds(plan.corners, w);
      return `<line x1="${cm(a[0])}" y1="${cm(a[1])}" x2="${cm(b[0])}" y2="${cm(b[1])}"/>`;
    })
    .join('');
  const arches = plan.openings
    .filter((o) => o.kind === 'arch')
    .map((arch) => {
      const [a, b] = openingEnds(plan.corners, arch);
      return `<line x1="${cm(a[0])}" y1="${cm(a[1])}" x2="${cm(b[0])}" y2="${cm(b[1])}"/>`;
    })
    .join('');
  const labels = wallLengths(plan.corners)
    .map((length, wall) => {
      const a = plan.corners[wall];
      const b = plan.corners[(wall + 1) % plan.corners.length];
      const n = inward(plan, wall);
      const text = `${Math.round(length * 100)} ${options.unit}`;
      // Outside the wall, at its middle, clear of it: half the text's height above a level wall,
      // half its width beside an upright one (a character is about 0.6 of the font size wide).
      const clear = font * 0.9 + (Math.abs(n[0]) * text.length * 0.6 * font) / 2;
      const at: Vec2 = [(a[0] + b[0]) / 2 - (n[0] * clear) / 100, (a[1] + b[1]) / 2 - (n[1] * clear) / 100];
      return `<text x="${cm(at[0])}" y="${cm(at[1])}">${escapeXml(text)}</text>`;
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
    `<polygon points="${plan.corners.map(pt).join(' ')}" fill="#f2f4f7" stroke="none"/>`,
    `<g stroke="#1d2430" stroke-width="${wall}" stroke-linecap="square">${walls}</g>`,
    `<g stroke="#3b82f6" stroke-width="${wall / 3}" fill="none">${windows}</g>`,
    `<g stroke="#6b7280" stroke-width="${Math.max(1.5, wall / 5)}" fill="none">${doors}</g>`,
    `<g stroke="#6b7280" stroke-width="${Math.max(1.5, wall / 5)}" stroke-dasharray="${wall * 1.5} ${wall}" fill="none">${arches}</g>`,
    `<g font-size="${font}" fill="#1d2430" text-anchor="middle" dominant-baseline="middle">${labels}</g>`,
    `<g font-size="${font}" fill="#4b5563">${lines}</g>`,
    '</svg>',
  ].join('\n');
}

/**
 * The plan as a DXF drawing (AutoCAD R12 text format, which every CAD program reads), in meters,
 * seen from above with y up: layers WALLS, DOORS (leaf and swing), WINDOWS, ARCHES (a line across
 * the gap, dashed by its layer's DASHED line type) and DIMENSIONS (each wall's length in
 * centimeters).
 */
export function planDxf(plan: FloorPlan): string {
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

  put(0, 'SECTION', 2, 'ENTITIES');
  for (const [a, b] of wallPieces(plan)) line('WALLS', a, b);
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
    const at: Vec2 = [(a[0] + b[0]) / 2 - inside[0] * 0.25, (a[1] + b[1]) / 2 - inside[1] * 0.25];
    const [x, y] = p(at);
    put(0, 'TEXT', 8, 'DIMENSIONS', 10, x, 20, y, 30, 0, 40, textHeight, 1, `${Math.round(length * 100)} cm`);
  });
  put(0, 'ENDSEC', 0, 'EOF');

  const lines: string[] = [];
  for (let i = 0; i < out.length; i += 2) lines.push(String(out[i]).padStart(3, ' '), String(out[i + 1]));
  return `${lines.join('\r\n')}\r\n`;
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

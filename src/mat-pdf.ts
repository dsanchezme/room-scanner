import { MARKER_CELLS, MAT_LAYOUTS, type MatPaper } from './mat';
import { markerCode } from './mat-detect';

/**
 * The scan mat as a one-page PDF to print (`mat.ts` has its geometry). Written by hand: a PDF
 * of filled rectangles and a few lines of text in the reader's built-in Helvetica needs no
 * library. Sizes are exact (1 pt = 1/72 in), and the file asks the printer not to scale it.
 * Pure: the texts come from the caller, in the user's language.
 */

export interface MatSheetTexts {
  title: string;
  /** Short lines under the title: how to print it and use it. */
  lines: string[];
  /** Label of the 10 cm check bar. */
  bar: string;
}

const PT_PER_M = 72 / 0.0254;
const pt = (m: number) => Math.round(m * PT_PER_M * 100) / 100;

/** A string in a PDF literal, in WinAnsi (Latin-1 for the accented letters of Spanish); other characters become '?'. */
function pdfString(text: string): string {
  let out = '(';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (code >= 32 && code < 127) out += ch;
    else if (code >= 160 && code <= 255) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += '?';
  }
  return `${out})`;
}

/** Splits text into lines of at most `max` characters, at spaces. */
export function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** The page's drawing commands (PDF content stream). */
function content(paper: MatPaper, texts: MatSheetTexts): string {
  const layout = MAT_LAYOUTS[paper];
  const pageH = pt(layout.height);
  /** A rectangle given in sheet meters from the top-left. */
  const rect = (u: number, v: number, w: number, h: number) =>
    `${pt(u)} ${pt(layout.height - v - h)} ${pt(w)} ${pt(h)} re f`;
  const ops: string[] = [];

  // Markers: a black square, then its white code cells.
  const cell = layout.marker / MARKER_CELLS;
  for (const m of layout.markers) {
    ops.push('0 g', rect(m.u, m.v, layout.marker, layout.marker), '1 g');
    markerCode(m.id).forEach((white, i) => {
      if (!white) return;
      const cx = (i % (MARKER_CELLS - 2)) + 1;
      const cy = Math.floor(i / (MARKER_CELLS - 2)) + 1;
      ops.push(rect(m.u + cx * cell, m.v + cy * cell, cell, cell));
    });
  }

  // The free middle, outlined in light grey, with a cross where the object goes.
  const { u0, v0, u1, v1 } = layout.free;
  const pad = 0.004;
  const [x0, x1] = [pt(u0 + pad), pt(u1 - pad)];
  const [y0, y1] = [pageH - pt(v1 - pad), pageH - pt(v0 + pad)];
  const [mx, my] = [pt((u0 + u1) / 2), pageH - pt((v0 + v1) / 2)];
  ops.push('0.75 G 0.6 w', `${x0} ${y0} ${pt(u1 - u0 - 2 * pad)} ${pt(v1 - v0 - 2 * pad)} re S`);
  ops.push(`${mx - 10} ${my} m ${mx + 10} ${my} l S`, `${mx} ${my - 10} m ${mx} ${my + 10} l S`);

  // Texts at the top of the free middle.
  const textX = x0 + 6;
  let textY = y1 - 16;
  ops.push('0.2 g', `BT /F2 11 Tf ${textX} ${textY} Td ${pdfString(texts.title)} Tj ET`);
  const maxChars = Math.floor((x1 - x0 - 12) / (8 * 0.5));
  for (const line of texts.lines.flatMap((l) => wrap(l, maxChars))) {
    textY -= 11;
    ops.push(`BT /F1 8 Tf ${textX} ${textY} Td ${pdfString(line)} Tj ET`);
  }

  // The 10 cm check bar, with a tick every centimeter, near the bottom of the free middle.
  const barLength = pt(0.1);
  const barX = mx - barLength / 2;
  const barY = y0 + 18;
  ops.push('0 g', `${barX} ${barY} ${barLength} 2.5 re f`);
  for (let i = 0; i <= 10; i++) {
    const x = barX + (barLength * i) / 10;
    const h = i % 5 === 0 ? 7 : 4;
    ops.push(`${x - 0.3} ${barY} 0.6 ${h + 2.5} re f`);
  }
  ops.push(`BT /F1 8 Tf ${barX} ${barY - 11} Td ${pdfString(texts.bar)} Tj ET`);
  return ops.join('\n');
}

/** The scan mat for `paper` as a PDF file. */
export function matPdf(paper: MatPaper, texts: MatSheetTexts): Uint8Array {
  const layout = MAT_LAYOUTS[paper];
  const stream = content(paper, texts);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(layout.width)} ${pt(layout.height)}] /Contents 4 0 R ` +
      '/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  // Everything above is ASCII, so string lengths are byte offsets.
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

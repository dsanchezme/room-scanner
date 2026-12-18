import { describe, expect, it } from 'vitest';
import { MAT_LAYOUTS } from '../src/mat';
import { matPdf, wrap } from '../src/mat-pdf';

const texts = { title: 'Scan mat', lines: ['Print at 100 % (actual size).', 'Pon el objeto aquí'], bar: '10 cm' };
const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

describe('matPdf', () => {
  it('writes a valid one-page PDF whose cross-reference table points at every object', () => {
    const pdf = text(matPdf('a4', texts));
    expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    const xrefAt = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xrefAt, xrefAt + 4)).toBe('xref');
    const offsets = [...pdf.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(offsets).toHaveLength(6);
    offsets.forEach((offset, i) => expect(pdf.slice(offset, offset + 8)).toBe(`${i + 1} 0 obj\n`));
    const length = Number(/\/Length (\d+) >>\nstream\n/.exec(pdf)![1]);
    const start = pdf.indexOf('stream\n') + 7;
    expect(pdf.slice(start + length, start + length + 10)).toBe('\nendstream');
  });

  it('is exactly the paper size and asks the printer not to scale it', () => {
    expect(text(matPdf('a4', texts))).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(text(matPdf('letter', texts))).toContain('/MediaBox [0 0 612 792]');
    expect(text(matPdf('a4', texts))).toContain('/PrintScaling /None');
  });

  it('draws every marker of the layout', () => {
    for (const paper of ['a4', 'letter'] as const) {
      const pdf = text(matPdf(paper, texts));
      const black = (pdf.match(/0 g\n[\d. ]+ re f\n1 g/g) ?? []).length;
      expect(black).toBe(MAT_LAYOUTS[paper].markers.length);
    }
  });

  it('writes accented letters in the PDF encoding and escapes parentheses', () => {
    const pdf = text(matPdf('a4', texts));
    expect(pdf).toContain('(Pon el objeto aqu\\355)');
    expect(pdf).toContain('(Print at 100 % \\(actual size\\).)');
  });
});

describe('wrap', () => {
  it('breaks lines at spaces within the limit', () => {
    expect(wrap('one two three four', 9)).toEqual(['one two', 'three', 'four']);
    expect(wrap('', 10)).toEqual([]);
  });
});

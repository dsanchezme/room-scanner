/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('bundled segmentation model', () => {
  it('is the exact file its notice names', () => {
    const notice = readFileSync('public/models/NOTICE.md', 'utf8');
    const expected = /SHA-256:\*\* `([0-9a-f]{64})`/.exec(notice)?.[1];
    const actual = createHash('sha256').update(readFileSync('public/models/u2netp.onnx')).digest('hex');
    expect(actual).toBe(expected);
  });
});

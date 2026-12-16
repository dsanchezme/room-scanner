import { describe, expect, it } from 'vitest';
import { formatBytes } from '../src/format';

describe('formatBytes', () => {
  it.each([
    [0, 'en', '0 B'],
    [999, 'en', '999 B'],
    [1500, 'en', '1.5 KB'],
    [427_000, 'en', '427 KB'],
    [11_234_000_000, 'en', '11 GB'],
    [1_500_000, 'es', '1,5 MB'],
  ])('%d bytes in %s is %s', (bytes, locale, expected) => {
    expect(formatBytes(bytes, locale)).toBe(expected);
  });
});

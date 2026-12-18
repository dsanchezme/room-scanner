// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { checkLimits, formatReport, meanReprojectionError, parseTruth, scoreRun, summarize } from '../src/benchmark';
import type { ModelResult } from '../../src/model-format';

const result = (length: number | null, width: number, height: number, registered = 40): ModelResult => ({
  version: 1,
  app: 'room-scanner',
  roomId: 'r',
  roomName: 'Sample room',
  floor: '',
  kind: 'room',
  createdAt: '2026-01-01T00:00:00.000Z',
  engine: { version: 'test', gpu: false },
  scale: { status: 'ESTIMATED', factor: 1, source: 'test' } as unknown as ModelResult['scale'],
  dimensions: {
    length: { valueCm: length, status: length == null ? 'PENDING' : 'ESTIMATED' },
    width: { valueCm: width, status: 'ESTIMATED' },
    height: { valueCm: height, status: 'ESTIMATED' },
  },
  outline: [],
  objects: [],
  walls: [],
  openings: [],
  stats: { photos: 50, registered, points: 1000 },
  warnings: [],
});

describe('parseTruth', () => {
  it('keeps positive numbers only', () => {
    expect(parseTruth({ lengthCm: 400, widthCm: -1, heightCm: '250' })).toEqual({ lengthCm: 400 });
    expect(parseTruth(null)).toEqual({});
  });
});

describe('meanReprojectionError', () => {
  it('averages the ERROR column of points3D.txt', () => {
    const text = ['# 3D point list', '1 0 0 0 255 0 0 0.5 1 2', '2 1 1 1 0 0 0 1.5 1 3', ''].join('\n');
    expect(meanReprojectionError(text)).toBe(1);
    expect(meanReprojectionError('# empty\n')).toBeNull();
  });
});

describe('scoreRun', () => {
  it('gives each dimension its signed error and the share of photos placed', () => {
    const s = scoreRun({
      name: 'room-1',
      truth: { lengthCm: 400, widthCm: 300 },
      result: result(408, 297, 250),
      photos: 50,
      reprojectionPx: 0.8,
      seconds: 60,
    });
    expect(s.ok).toBe(true);
    expect(s.registeredShare).toBe(0.8);
    expect(s.dimensions.length!.error).toBeCloseTo(0.02, 9);
    expect(s.dimensions.width!.error).toBeCloseTo(-0.01, 9);
    expect(s.dimensions.height).toBeUndefined(); // no truth for it
  });

  it('scores a failed run as nothing placed', () => {
    const s = scoreRun({
      name: 'x',
      truth: { lengthCm: 1 },
      result: null,
      photos: 30,
      reprojectionPx: null,
      seconds: 1,
      error: 'boom',
    });
    expect(s).toMatchObject({ ok: false, error: 'boom', registeredShare: 0, photos: 30 });
    expect(s.dimensions.length!.error).toBeNull();
  });
});

describe('summarize, checkLimits and formatReport', () => {
  const scores = [
    scoreRun({
      name: 'a',
      truth: { lengthCm: 400 },
      result: result(404, 1, 1),
      photos: 50,
      reprojectionPx: 1,
      seconds: 1,
    }),
    scoreRun({
      name: 'b',
      truth: { lengthCm: 100, widthCm: 50 },
      result: result(null, 55, 1, 20),
      photos: 50,
      reprojectionPx: 1,
      seconds: 1,
    }),
  ];

  it('summarizes errors and photos placed', () => {
    const sum = summarize(scores);
    expect(sum.runs).toBe(2);
    expect(sum.meanRegisteredShare).toBeCloseTo(0.6, 9);
    expect(sum.meanAbsError).toBeCloseTo(0.055, 9);
    expect(sum.maxAbsError).toBeCloseTo(0.1, 9);
    expect(sum.missingDimensions).toBe(1);
  });

  it('lists what breaks the limits in plain words', () => {
    expect(checkLimits(scores, { maxAbsError: 0.03, minRegisteredShare: 0.75 })).toEqual([
      'b: 40.0 % of photos placed, below 75.0 %',
      'b: no length',
      'b: width off by 10.0 %, above 3.0 %',
    ]);
  });

  it('writes one table row per capture', () => {
    const report = formatReport(scores);
    expect(report).toContain('| a | 40/50 (80.0 %) | 1.00 | 404.0 / 400.0 (+1.0 %) | – | – | 1 |');
    expect(report).toContain('Dimension error: mean 5.5 %, worst 10.0 %, missing 1.');
  });
});

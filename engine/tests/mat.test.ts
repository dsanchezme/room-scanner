// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CameraPose } from '../src/colmap';
import { parseManifest, type Capture } from '../src/manifest';
import { mulMatVec, type Vec3 } from '../src/math';
import { analyzeObject } from '../src/object-analysis';
import { matScale } from '../src/process';
import { syntheticObjectScene, TILTED } from './helpers';

/** An object photographed on the scan mat (pattern `mat`): the engine takes the scale from the mat. */

const SCALE = 0.37; // reconstruction units per meter
const OFFSET: Vec3 = [3, -1, 7];
const toModel = (p: Vec3): Vec3 => {
  const r = mulMatVec(TILTED, p);
  return [r[0] * SCALE + OFFSET[0], r[1] * SCALE + OFFSET[1], r[2] * SCALE + OFFSET[2]];
};

const matCenters: Vec3[] = [
  [0.4, 0.3, 0],
  [0, 0.3, 0.4],
  [-0.4, 0.3, 0],
  [0, 0.5, -0.3],
];

const capture = (pattern = 'mat'): Capture => ({
  version: 4,
  roomId: 'o1',
  roomName: 'Sample block',
  floor: '',
  kind: 'object',
  matcher: 'exhaustive',
  pattern,
  measures: [],
  photos: matCenters.map((center, i) => ({
    file: `photos/00${i + 1}.jpg`,
    width: 8,
    height: 6,
    spot: 0,
    mat: { center },
  })),
});

const cameras = matCenters.map((c, i) => ({ name: `00${i + 1}.jpg`, center: toModel(c) }) as CameraPose);

describe('an object on the scan mat', () => {
  it('reads the camera centers the mat gave, and ignores unsound ones', () => {
    const c = parseManifest({
      version: 4,
      app: 'room-scanner',
      room: { id: 'o1', kind: 'object' },
      capture: { pattern: 'mat', matcher: 'exhaustive' },
      shots: [
        { file: 'photos/001.jpg', mat: { center: [0.1, 0.2, -0.3] } },
        { file: 'photos/002.jpg', mat: null },
        { file: 'photos/003.jpg', mat: { center: [1, 'x', 2] } },
        { file: 'photos/004.jpg', mat: { center: [1e6, 0, 0] } },
        { file: 'photos/005.jpg' },
      ],
    });
    expect(c.pattern).toBe('mat');
    expect(c.photos.map((p) => p.mat)).toEqual([{ center: [0.1, 0.2, -0.3] }, null, null, null, null]);
  });

  it('measures meters per reconstruction unit from where both put the cameras', () => {
    expect(matScale(capture(), cameras)).toBeCloseTo(1 / SCALE, 9);
    expect(matScale(capture('orbit'), cameras)).toBeNull();
    expect(matScale(capture(), cameras.slice(0, 2))).toBeNull();
  });

  it('does the same with the camera centers AR tracking gave', () => {
    const ar = capture('ar');
    const withAr: Capture = { ...ar, photos: ar.photos.map((p) => ({ ...p, mat: null, ar: p.mat })) };
    expect(matScale(withAr, cameras)).toBeCloseTo(1 / SCALE, 9);
    const parsed = parseManifest({
      version: 4,
      app: 'room-scanner',
      room: { id: 'o1', kind: 'object' },
      capture: { pattern: 'ar', matcher: 'exhaustive' },
      shots: [{ file: 'photos/001.jpg', ar: { center: [0.1, 1.2, -0.3] } }, { file: 'photos/002.jpg' }],
    });
    expect(parsed.photos.map((p) => p.ar)).toEqual([{ center: [0.1, 1.2, -0.3] }, null]);
  });

  it('scales the object from the mat, the tape only checking it', () => {
    const scene = syntheticObjectScene({ rotation: TILTED, scale: SCALE, offset: OFFSET });
    const onMat = analyzeObject({ points: scene.points, cameras: scene.cameras, measures: [], matFactor: 1 / SCALE });
    expect(onMat.warnings).toEqual([]);
    expect(onMat.scale).toEqual({ status: 'ESTIMATED', factor: 1 / SCALE, sources: ['scanMat'], spread: 0 });
    expect(Math.abs(onMat.dimensions.length.valueCm! - 160)).toBeLessThanOrEqual(3);
    expect(onMat.dimensions.length.status).toBe('ESTIMATED');
    // A mat printed far too small: the tape disagrees, and the model says so.
    const checked = analyzeObject({
      points: scene.points,
      cameras: scene.cameras,
      measures: [{ key: 'objectLength', valueCm: 130 }],
      matFactor: 1 / SCALE,
    });
    expect(checked.scale.sources).toEqual(['scanMat', 'objectLength']);
    expect(checked.warnings).toContain('scaleDisagrees');
  });
});

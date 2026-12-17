import { describe, expect, it } from 'vitest';
import { ArchiveError, shotsFromArchive } from '../src/archive-import';
import { buildManifest } from '../src/export';
import { newRoom, type Shot } from '../src/db';

const room = { ...newRoom('p1', 'Living room', '1'), id: 'r1' };
const shot = (takenAt: number, spot: number): Shot => ({
  id: `s${takenAt}`,
  roomId: 'r1',
  blob: new Blob(['jpeg']),
  width: 3000,
  height: 4000,
  takenAt,
  headingDeg: 90,
  pitchDeg: null,
  spot,
  sharpness: 41.5,
  stepsSinceLast: 2,
  auto: true,
});
const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
let n = 0;
const newId = () => `new-${++n}`;

describe('shotsFromArchive', () => {
  it('reads back the photos and their sensor data', async () => {
    const shots = [shot(1_000, 0), shot(2_000, 1)];
    const manifest = buildManifest(room, shots, new Date(5_000), 'test');
    const files = {
      'manifest.json': encode(manifest),
      'photos/001.jpg': new Uint8Array([1, 2]),
      'photos/002.jpg': new Uint8Array([3]),
    };
    const result = shotsFromArchive(files, 'r1', newId);
    const comparable = (s: Shot) => ({ ...s, id: '', blob: null });
    expect(result.map(comparable)).toEqual(shots.map(comparable));
    expect(new Set(result.map((s) => s.id)).size).toBe(2);
    expect(new Uint8Array(await result[0].blob.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
  });

  it("brings back the chosen object's place and outline with each photo", async () => {
    const target = { x: 0.5, y: 0.4, box: { x: 0.25, y: 0.125, w: 0.5, h: 0.5 } };
    const shots = [{ ...shot(1_000, 0), target, mask: new Blob(['png']) }, shot(2_000, 0)];
    const manifest = buildManifest(room, shots, new Date(5_000), 'test');
    const files = {
      'manifest.json': encode(manifest),
      'photos/001.jpg': new Uint8Array([1]),
      'photos/002.jpg': new Uint8Array([2]),
      'masks/001.png': new Uint8Array([9, 9]),
    };
    const [chosen, plain] = shotsFromArchive(files, 'r1', newId);
    expect(chosen.target).toEqual(target);
    expect(new Uint8Array(await chosen.mask!.arrayBuffer())).toEqual(new Uint8Array([9, 9]));
    expect(plain.target).toBeUndefined();
    expect(plain.mask).toBeUndefined();
  });

  it('skips photos missing from the archive', () => {
    const manifest = buildManifest(room, [shot(1, 0), shot(2, 0)], new Date(), 'test');
    const files = { 'manifest.json': encode(manifest), 'photos/002.jpg': new Uint8Array([1]) };
    expect(shotsFromArchive(files, 'r1', newId).map((s) => s.takenAt)).toEqual([2]);
  });

  it('refuses an archive without a manifest, or of another space', () => {
    expect(() => shotsFromArchive({}, 'r1', newId)).toThrow(ArchiveError);
    expect(() => shotsFromArchive({ 'manifest.json': encode('x') }, 'r1', newId)).toThrow(ArchiveError);
    const manifest = buildManifest(room, [], new Date(), 'test');
    expect(() => shotsFromArchive({ 'manifest.json': encode(manifest) }, 'other', newId)).toThrow(ArchiveError);
    expect(() => shotsFromArchive({ 'manifest.json': new Uint8Array([123]) }, 'r1', newId)).toThrow(ArchiveError);
  });
});

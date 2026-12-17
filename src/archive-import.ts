import type { Shot } from './db';
import type { Manifest, ManifestShot } from './export';

/**
 * Reads the photos back out of a capture archive (the .zip made by `export.ts`), so a space that
 * arrived from another device through sync can get its photos from Drive. Pure: the caller unzips.
 */

export class ArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveError';
  }
}

const isNumberOrNull = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));

function isManifestShot(v: unknown): v is ManifestShot {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.file === 'string' &&
    typeof s.takenAt === 'string' &&
    Number.isFinite(Date.parse(s.takenAt)) &&
    typeof s.width === 'number' &&
    typeof s.height === 'number' &&
    isNumberOrNull(s.headingDeg) &&
    isNumberOrNull(s.pitchDeg) &&
    typeof s.spot === 'number'
  );
}

const isShare = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** The chosen object's place in a photo, as the manifest gives it (v4), if it is sound. */
function targetOf(raw: unknown): Shot['target'] {
  const t = raw as { x?: unknown; y?: unknown; box?: unknown } | null | undefined;
  if (!t || !isShare(t.x) || !isShare(t.y) || !Array.isArray(t.box) || !t.box.every(isShare) || t.box.length !== 4) {
    return undefined;
  }
  const [x, y, w, h] = t.box as number[];
  return { x: t.x, y: t.y, box: { x, y, w, h } };
}

/**
 * The photos of an unzipped capture archive, as photos of the space `roomId`. Throws
 * `ArchiveError` when the archive has no manifest or belongs to another space. A photo listed in
 * the manifest but missing from the archive is skipped. The chosen object's place and outline
 * (v4) come back with their photo, so processing on this device uses them too.
 */
export function shotsFromArchive(files: Record<string, Uint8Array>, roomId: string, newId: () => string): Shot[] {
  const raw = files['manifest.json'];
  if (!raw) throw new ArchiveError('The archive has no manifest.json');
  let manifest: Partial<Manifest>;
  try {
    manifest = JSON.parse(new TextDecoder().decode(raw)) as Partial<Manifest>;
  } catch {
    throw new ArchiveError('The manifest is not valid JSON');
  }
  if (manifest.app !== 'room-scanner' || manifest.room?.id !== roomId) {
    throw new ArchiveError('The archive belongs to another space');
  }
  return (Array.isArray(manifest.shots) ? manifest.shots : []).filter(isManifestShot).flatMap((s) => {
    const bytes = files[s.file];
    if (!bytes) return [];
    const target = targetOf(s.target);
    const maskBytes = typeof s.mask === 'string' && s.mask.startsWith('masks/') ? files[s.mask] : undefined;
    return [
      {
        id: newId(),
        roomId,
        blob: new Blob([bytes as BlobPart], { type: 'image/jpeg' }),
        width: s.width,
        height: s.height,
        takenAt: Date.parse(s.takenAt),
        headingDeg: s.headingDeg,
        pitchDeg: s.pitchDeg,
        spot: s.spot,
        sharpness: typeof s.sharpness === 'number' ? s.sharpness : 0,
        stepsSinceLast: typeof s.stepsSinceLast === 'number' ? s.stepsSinceLast : 0,
        auto: s.auto === true,
        ...(target ? { target } : {}),
        ...(maskBytes ? { mask: new Blob([maskBytes as BlobPart], { type: 'image/png' }) } : {}),
      },
    ];
  });
}

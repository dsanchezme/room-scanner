/**
 * Reads and checks a capture's `manifest.json` (written by the app's `src/export.ts`; the engine
 * does not import it, since that module needs a browser). The archive
 * comes from outside the engine, so nothing in it is trusted: unknown fields are ignored and
 * anything the pipeline relies on is checked. Pure.
 */

export const SUPPORTED_VERSIONS = [2, 3];

export interface Capture {
  version: number;
  roomId: string;
  roomName: string;
  floor: string;
  kind: string;
  matcher: 'exhaustive' | 'sequential';
  measures: { key: string; valueCm: number | null }[];
  /** Photo files inside the archive, e.g. `photos/001.jpg`, in capture order. */
  photos: { file: string; width: number; height: number }[];
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

/** Photo paths the engine accepts: `photos/<name>.jpg`, no folders, no tricks. */
export const PHOTO_PATH = /^photos\/[\w-]{1,64}\.jpe?g$/i;

export function parseManifest(raw: unknown): Capture {
  if (typeof raw !== 'object' || raw === null) throw new ManifestError('manifest.json is not an object');
  const m = raw as Record<string, unknown>;
  if (m.app !== 'room-scanner') throw new ManifestError('Not a Room Scanner capture');
  if (typeof m.version !== 'number' || !SUPPORTED_VERSIONS.includes(m.version)) {
    throw new ManifestError(`Unsupported capture version: ${String(m.version)}`);
  }
  const room = (m.room ?? {}) as Record<string, unknown>;
  if (typeof room.id !== 'string' || !room.id) throw new ManifestError('The capture has no space id');
  if (!Array.isArray(m.shots) || !m.shots.length) throw new ManifestError('The capture has no photos');
  const photos = (m.shots as { file?: unknown; width?: unknown; height?: unknown }[]).map((s, i) => {
    if (typeof s?.file !== 'string' || !PHOTO_PATH.test(s.file)) {
      throw new ManifestError(`Invalid photo name at position ${i + 1}`);
    }
    return { file: s.file, width: Number(s.width) || 0, height: Number(s.height) || 0 };
  });
  if (new Set(photos.map((p) => p.file)).size !== photos.length) throw new ManifestError('Duplicate photo names');
  const measures = (Array.isArray(m.measures) ? (m.measures as { key?: unknown; valueCm?: unknown }[]) : [])
    .filter((x): x is { key: string; valueCm?: unknown } => typeof x?.key === 'string')
    .map((x) => ({
      key: x.key,
      valueCm: typeof x.valueCm === 'number' && Number.isFinite(x.valueCm) && x.valueCm > 0 ? x.valueCm : null,
    }));
  const capture = (m.capture ?? {}) as Record<string, unknown>;
  return {
    version: m.version as number,
    roomId: room.id,
    roomName: typeof room.name === 'string' ? room.name : '',
    floor: typeof room.floor === 'string' ? room.floor : '',
    kind: typeof room.kind === 'string' ? room.kind : 'room', // v2 had no kinds: all rooms
    matcher: capture.matcher === 'sequential' ? 'sequential' : 'exhaustive',
    measures,
    photos,
  };
}

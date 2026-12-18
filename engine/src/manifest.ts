/**
 * Reads and checks a capture's `manifest.json` (written by the app's `src/export.ts`; the engine
 * does not import it, since that module needs a browser). The archive
 * comes from outside the engine, so nothing in it is trusted: unknown fields are ignored and
 * anything the pipeline relies on is checked. Pure.
 */

import { parsePhotoCamera, PHOTO_SOURCES, type PhotoCamera, type PhotoSource } from '../../src/photo-camera';

export const SUPPORTED_VERSIONS = [2, 3, 4, 5];

export interface Capture {
  version: number;
  roomId: string;
  roomName: string;
  floor: string;
  kind: string;
  matcher: 'exhaustive' | 'sequential';
  /**
   * How the photos were taken (v3): `hand` means a small object turned in front of a still
   * phone, so only the object (its masks) may be used to place the photos.
   */
  pattern: string;
  measures: { key: string; valueCm: number | null }[];
  /**
   * Photo files inside the archive, e.g. `photos/001.jpg`, in capture order. From v4, a photo of
   * an object the user chose by tapping it also has the object's center (shares of the photo)
   * and its outline (`masks/001.png`).
   */
  photos: {
    file: string;
    width: number;
    height: number;
    /** Capture place, pass, ring or turn (0-based). */
    spot?: number;
    target?: { x: number; y: number } | null;
    mask?: string | null;
    /** Scan mat captures (pattern `mat`): the camera center the mat gave, meters, if it placed the photo. */
    mat?: { center: [number, number, number] } | null;
    /** AR captures (pattern `ar`): the camera center AR tracking gave, meters in the session's space. */
    ar?: { center: [number, number, number] } | null;
    /** v5, AR and scan mat captures: the camera's full pose and lens, if sound (`photo-camera.ts`). */
    camera?: PhotoCamera | null;
    /** v5: where the photo came from, if recorded. */
    source?: PhotoSource | null;
  }[];
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

/** Photo paths the engine accepts: `photos/<name>.jpg`, no folders, no tricks. */
export const PHOTO_PATH = /^photos\/[\w-]{1,64}\.jpe?g$/i;
/** Mask paths the engine accepts: `masks/<name>.png`. */
export const MASK_PATH = /^masks\/[\w-]{1,64}\.png$/i;

const share = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** A camera center from the scan mat or AR tracking, if the manifest gives a sound one (within 10 m of the origin). */
function parseMat(raw: unknown): { center: [number, number, number] } | null {
  const center = (raw as { center?: unknown } | null)?.center;
  if (!Array.isArray(center) || center.length !== 3) return null;
  const ok = center.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 10);
  return ok ? { center: [center[0], center[1], center[2]] as [number, number, number] } : null;
}

/** The object's center in a photo, if the manifest gives a sound one. */
function parseTarget(raw: unknown): { x: number; y: number } | null {
  const t = raw as { x?: unknown; y?: unknown } | null;
  return t && share(t.x) && share(t.y) ? { x: t.x as number, y: t.y as number } : null;
}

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
  type RawShot = {
    file?: unknown;
    width?: unknown;
    height?: unknown;
    spot?: unknown;
    target?: unknown;
    mask?: unknown;
    mat?: unknown;
    ar?: unknown;
    camera?: unknown;
    source?: unknown;
  };
  const photos = (m.shots as RawShot[]).map((s, i) => {
    if (typeof s?.file !== 'string' || !PHOTO_PATH.test(s.file)) {
      throw new ManifestError(`Invalid photo name at position ${i + 1}`);
    }
    if (s.mask != null && (typeof s.mask !== 'string' || !MASK_PATH.test(s.mask))) {
      throw new ManifestError(`Invalid mask name at position ${i + 1}`);
    }
    const width = Number(s.width) || 0;
    const height = Number(s.height) || 0;
    return {
      file: s.file,
      width,
      height,
      spot: Number.isInteger(s.spot) && (s.spot as number) >= 0 ? (s.spot as number) : 0,
      target: parseTarget(s.target),
      mask: typeof s.mask === 'string' ? s.mask : null,
      mat: parseMat(s.mat),
      ar: parseMat(s.ar),
      // A camera that does not add up is dropped, never trusted: the photo is then placed by COLMAP alone.
      camera: parsePhotoCamera(s.camera, width, height),
      source: PHOTO_SOURCES.includes(s.source as PhotoSource) ? (s.source as PhotoSource) : null,
    };
  });
  if (new Set(photos.map((p) => p.file)).size !== photos.length) throw new ManifestError('Duplicate photo names');
  const masks = photos.flatMap((p) => (p.mask ? [p.mask] : []));
  if (new Set(masks).size !== masks.length) throw new ManifestError('Duplicate mask names');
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
    pattern: typeof capture.pattern === 'string' ? capture.pattern : 'sphere',
    measures,
    photos,
  };
}

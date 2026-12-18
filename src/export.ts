import { zip, type Zippable } from 'fflate';
import { listShots, type Room, type Shot } from './db';
import { kindOf, profileOf, usesAr, type CaptureKind, type KindProfile } from './kinds';
import { arPhotoCamera } from './ar';
import { cameraCenter, matCamera, solveMat } from './mat';
import { photoCamera, type PhotoCamera, type PhotoSource } from './photo-camera';

/**
 * Packs a room into a .zip: the original photos plus a manifest.json with the measurements and
 * per-photo sensor data, and for an object chosen by tapping it, its outline in each photo
 * (`masks/*.png`). This archive is the input of the PC processing engine.
 */

/**
 * v3 adds the kind of space, its capture pattern and processing hints; v4 the chosen object's
 * place (`target`) and outline (`mask`) in each photo; v5 each photo's full camera (`camera`:
 * pose and lens, from AR tracking or the scan mat) and where the photo came from (`source`).
 * A capture is written with the lowest version that holds what it has, so engines installed
 * before a version keep processing the captures that do not need it.
 */
export const MANIFEST_VERSION = 5;
const MANIFEST_VERSION_WITH_TARGETS = 4;
const MANIFEST_VERSION_WITHOUT_TARGETS = 3;

export interface ManifestShot {
  file: string;
  takenAt: string;
  width: number;
  height: number;
  headingDeg: number | null;
  pitchDeg: number | null;
  /** Place (sphere), pass (path), ring (orbit) or turn (hand) index, 0-based. */
  spot: number;
  sharpness: number;
  stepsSinceLast: number;
  auto: boolean;
  /** Where the chosen object is in the photo (shares of it), or null when none was chosen. */
  target: { x: number; y: number; box: [number, number, number, number] } | null;
  /** The chosen object's outline (`masks/<n>.png`, white = object), or null. */
  mask: string | null;
  /**
   * Scan mat captures only: where the camera was, in meters from the middle of the printed mat
   * (Y up), or null if the mat could not place the photo. The engine takes the scale from it.
   */
  mat?: { center: [number, number, number] } | null;
  /** AR captures only: where AR tracking put the camera, meters in the session's space (Y up), or null. */
  ar?: { center: [number, number, number] } | null;
  /**
   * v5, AR and scan mat captures: the camera's full pose and lens (`photo-camera.ts`), or null
   * when neither placed the photo. The engine gives them to COLMAP instead of guessing them.
   */
  camera?: PhotoCamera | null;
  /** v5: where the photo came from, when the app recorded it (`photo`, `video` or `ar`). */
  source?: PhotoSource;
}

export interface Manifest {
  version: number;
  app: 'room-scanner';
  exportedAt: string;
  device: string;
  room: { id: string; name: string; floor: string; kind: CaptureKind };
  /** How the photos were taken and how the engine should match them. */
  capture: { pattern: KindProfile['pattern'] } & KindProfile['processing'];
  /** Only values typed by the user. Empty ones are explicitly marked PENDING. */
  measures: { key: string; required: boolean; valueCm: number | null; status: 'MEASURED' | 'PENDING' }[];
  shots: ManifestShot[];
}

export function photoFileName(index: number, total: number) {
  return `photos/${String(index + 1).padStart(Math.max(3, String(total).length), '0')}.jpg`;
}

export function maskFileName(index: number, total: number) {
  return photoFileName(index, total)
    .replace(/^photos\//, 'masks/')
    .replace(/\.jpg$/, '.png');
}

/** Builds the manifest. Pure, so the archive format is covered by unit tests. */
export function buildManifest(room: Room, shots: readonly Shot[], exportedAt: Date, device: string): Manifest {
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const onMat = profileOf(room).pattern === 'mat';
  const withAr = usesAr(profileOf(room).pattern);
  /** Where AR tracking put photo `i`'s camera, to the tenth of a millimeter. */
  const arOf = (s: Shot): ManifestShot['ar'] => {
    if (!s.ar) return null;
    const [x, y, z] = [12, 13, 14].map((k) => Math.round(s.ar!.view[k] * 10000) / 10000);
    return { center: [x, y, z] };
  };
  const mat = onMat ? solveMat(shots.map((s) => ({ width: s.width, height: s.height, sightings: s.mat ?? [] }))) : null;
  /** Where the mat says photo `i` was taken, to the tenth of a millimeter. */
  const matOf = (i: number): ManifestShot['mat'] => {
    const placed = mat?.views[i];
    if (!placed) return null;
    const [x, y, z] = cameraCenter(placed.pose).map((v) => Math.round(v * 10000) / 10000);
    return { center: [x, y, z] };
  };
  /** Photo `i`'s full camera, from AR tracking or the mat; null when neither placed it. */
  const cameraOf = (s: Shot, i: number): PhotoCamera | null => {
    if (withAr) return s.ar ? arPhotoCamera(s.ar, s.width, s.height) : null;
    const placed = mat?.views[i];
    return placed ? photoCamera('mat', matCamera(placed.pose, mat!.focal, s.width, s.height)) : null;
  };
  const cameras = onMat || withAr ? shots.map(cameraOf) : null;
  const version =
    cameras?.some(Boolean) || shots.some((s) => s.source)
      ? MANIFEST_VERSION
      : shots.some((s) => s.target || s.mask)
        ? MANIFEST_VERSION_WITH_TARGETS
        : MANIFEST_VERSION_WITHOUT_TARGETS;
  return {
    version,
    app: 'room-scanner',
    exportedAt: exportedAt.toISOString(),
    device,
    room: { id: room.id, name: room.name, floor: room.floor, kind: kindOf(room) },
    capture: { pattern: profileOf(room).pattern, ...profileOf(room).processing },
    measures: room.measures.map((m) => ({
      key: m.key,
      required: m.required,
      valueCm: m.valueCm,
      status: m.valueCm == null ? 'PENDING' : 'MEASURED',
    })),
    shots: shots.map((s, i) => ({
      file: photoFileName(i, shots.length),
      takenAt: new Date(s.takenAt).toISOString(),
      width: s.width,
      height: s.height,
      headingDeg: s.headingDeg,
      pitchDeg: s.pitchDeg,
      spot: s.spot,
      sharpness: round(s.sharpness),
      stepsSinceLast: s.stepsSinceLast,
      auto: s.auto,
      target: s.target
        ? {
            x: round(s.target.x),
            y: round(s.target.y),
            box: [s.target.box.x, s.target.box.y, s.target.box.w, s.target.box.h].map(round) as [
              number,
              number,
              number,
              number,
            ],
          }
        : null,
      mask: s.mask ? maskFileName(i, shots.length) : null,
      ...(onMat ? { mat: matOf(i) } : {}),
      ...(withAr ? { ar: arOf(s) } : {}),
      ...(cameras ? { camera: cameras[i] } : {}),
      ...(s.source ? { source: s.source } : {}),
    })),
  };
}

/** File-system friendly archive name, e.g. `capture-2-Bedroom_3.zip`. */
export function archiveName(room: Pick<Room, 'name' | 'floor'>) {
  const clean = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^\w-]+/g, '_')
      .replace(/^[_-]+|[_-]+$/g, '');
  const safe = [room.floor, room.name].map(clean).filter(Boolean).join('-');
  return `capture-${safe || 'room'}.zip`;
}

export async function buildRoomZip(room: Room): Promise<File> {
  const shots = await listShots(room.id);
  const files: Zippable = {};
  for (let i = 0; i < shots.length; i++) {
    // JPEGs are already compressed: store them as-is (level 0).
    files[photoFileName(i, shots.length)] = [new Uint8Array(await shots[i].blob.arrayBuffer()), { level: 0 }];
    const mask = shots[i].mask;
    if (mask) files[maskFileName(i, shots.length)] = [new Uint8Array(await mask.arrayBuffer()), { level: 0 }];
  }
  const manifest = buildManifest(room, shots, new Date(), navigator.userAgent);
  files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  const data = await new Promise<Uint8Array>((resolve, reject) =>
    zip(files, (err, out) => (err ? reject(err) : resolve(out))),
  );
  return new File([data as BlobPart], archiveName(room), { type: 'application/zip' });
}

/**
 * On phones, opens the share sheet (Drive, email, nearby share…); otherwise downloads the file.
 * Resolves to false if the user cancelled the share sheet.
 */
export async function shareOrDownload(file: File): Promise<boolean> {
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return true;
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return false; // user cancelled
      console.warn('Share failed, downloading instead', error);
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  return true;
}

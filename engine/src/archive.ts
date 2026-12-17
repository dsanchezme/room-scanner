import { unzipSync } from 'fflate';
import { ManifestError, MASK_PATH, parseManifest, PHOTO_PATH, type Capture } from './manifest';

/**
 * Opens a capture archive (`manifest.json` + `photos/*.jpg`, and `masks/*.png` for an object
 * chosen by tapping it) safely. Pure: bytes in, files out.
 *
 * Only the manifest and photos named in it are extracted, by exact name, so paths like
 * `../../x` can never be written; sizes are capped before anything is inflated.
 */

/** A room is a few hundred phone photos; 8 GB leaves ample room and stops zip bombs. */
export const MAX_UNPACKED_BYTES = 8 * 1024 ** 3;
const MAX_MANIFEST_BYTES = 10 * 1024 ** 2;

export interface OpenedCapture {
  capture: Capture;
  /** Photo bytes by file name without the `photos/` folder (e.g. `001.jpg`). */
  photos: Map<string, Uint8Array>;
  /** Mask bytes by the photo file name they belong to (e.g. `001.jpg`). */
  masks: Map<string, Uint8Array>;
}

export function openCapture(zip: Uint8Array, maxBytes = MAX_UNPACKED_BYTES): OpenedCapture {
  let unpacked = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip, {
      filter: (file) => {
        const wanted = file.name === 'manifest.json' || PHOTO_PATH.test(file.name) || MASK_PATH.test(file.name);
        if (!wanted) return false;
        if (file.name === 'manifest.json' && file.originalSize > MAX_MANIFEST_BYTES) {
          throw new ManifestError('manifest.json is too large');
        }
        unpacked += file.originalSize;
        if (unpacked > maxBytes) throw new ManifestError('The capture is too large');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ManifestError) throw error;
    throw new ManifestError('The file is not a valid .zip archive');
  }
  const manifestBytes = files['manifest.json'];
  if (!manifestBytes) throw new ManifestError('The archive has no manifest.json');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new ManifestError('manifest.json is not valid JSON');
  }
  const capture = parseManifest(raw);
  const photos = new Map<string, Uint8Array>();
  for (const photo of capture.photos) {
    const bytes = files[photo.file];
    if (!bytes) throw new ManifestError(`Photo missing from the archive: ${photo.file}`);
    photos.set(photo.file.slice('photos/'.length), bytes);
  }
  // A missing mask only means that photo's outline is not used: the photo itself still is.
  const masks = new Map<string, Uint8Array>();
  for (const photo of capture.photos) {
    const bytes = photo.mask ? files[photo.mask] : undefined;
    if (bytes) masks.set(photo.file.slice('photos/'.length), bytes);
  }
  return { capture, photos, masks };
}

/** Reads only the manifest, to check an archive and name its job before the heavy work. */
export function readCaptureInfo(zip: Uint8Array): Capture {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip, {
      filter: (file) => {
        if (file.name !== 'manifest.json') return false;
        if (file.originalSize > MAX_MANIFEST_BYTES) throw new ManifestError('manifest.json is too large');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ManifestError) throw error;
    throw new ManifestError('The file is not a valid .zip archive');
  }
  if (!files['manifest.json']) throw new ManifestError('The archive has no manifest.json');
  try {
    return parseManifest(JSON.parse(new TextDecoder().decode(files['manifest.json'])));
  } catch (error) {
    if (error instanceof ManifestError) throw error;
    throw new ManifestError('manifest.json is not valid JSON');
  }
}

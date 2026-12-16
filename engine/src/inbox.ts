/**
 * The inbox folder: captures copied there (by hand, or synced by Google Drive for desktop) are
 * processed on their own. A file is taken only once its size and date stop changing between two
 * looks, so a copy or a sync still in progress is never read half-written. Pure decision logic;
 * `main.ts` does the file system work.
 */

export interface FileSeen {
  name: string;
  size: number;
  mtimeMs: number;
}

export type Snapshot = Map<string, string>;

const signature = (f: FileSeen) => `${f.size}:${f.mtimeMs}`;

/** Archives in the listing: `.zip` files, not hidden or temporary. */
export function isCaptureFile(name: string): boolean {
  return /\.zip$/i.test(name) && !name.startsWith('.') && !name.startsWith('~');
}

/**
 * Compares a new listing with the previous one. Returns the files that are ready (unchanged
 * since the last look) and the snapshot to keep for the next look.
 */
export function readyFiles(previous: Snapshot, listing: readonly FileSeen[]): { ready: string[]; next: Snapshot } {
  const next: Snapshot = new Map();
  const ready: string[] = [];
  for (const file of listing) {
    if (!isCaptureFile(file.name) || file.size === 0) continue;
    const sig = signature(file);
    next.set(file.name, sig);
    if (previous.get(file.name) === sig) ready.push(file.name);
  }
  return { ready, next };
}

/** Name of the model written for an inbox archive: `capture-2-Bedroom.zip` → `capture-2-Bedroom.glb`. */
export function modelNameFor(archive: string): string {
  return archive.replace(/\.zip$/i, '') + '.glb';
}

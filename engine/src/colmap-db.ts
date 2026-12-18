import { DatabaseSync } from 'node:sqlite';

/**
 * Reads COLMAP's database (SQLite) for what the pipeline must agree with: the id COLMAP gave
 * each photo. `feature_extractor` reads photos on several threads, so ids do not follow file
 * names. Uses Node's built-in SQLite (Node 22.13+), opened read-only.
 */
export function readImageIds(databasePath: string): Map<string, number> {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = db.prepare('SELECT image_id, name FROM images').all() as { image_id: number; name: string }[];
    return new Map(rows.map((r) => [r.name, Number(r.image_id)]));
  } finally {
    db.close();
  }
}

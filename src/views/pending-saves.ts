import { parsePending, withoutSaved, type PendingSaves } from '../auto-transfer';

/** The captures waiting to be saved to Drive by themselves (`auto-transfer.ts`), kept on this device. */

const KEY = 'room-scanner.autoSavePending';

export const readPending = () => parsePending(localStorage.getItem(KEY));
export const keepPending = (pending: PendingSaves) => localStorage.setItem(KEY, JSON.stringify(pending));
export const clearPending = () => localStorage.removeItem(KEY);

/** Call when an upload starts; call what it returns when it succeeds, so the capture stops waiting. */
export function pendingUpload(roomId: string): () => void {
  const stamp = readPending()[roomId];
  return () => keepPending(withoutSaved(readPending(), roomId, stamp));
}

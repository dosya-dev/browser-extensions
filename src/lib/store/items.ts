import { withStore, withStores, request } from "./db";
import type { SaveItem } from "../messages";
const DAY = 86_400_000;
export const ITEM_RETENTION_MS = 30 * DAY;
export const FAILED_BLOB_RETENTION_MS = 7 * DAY;
export const CAPTURE_STALE_MS = 10 * 60_000;
export const UPLOAD_STALE_MS = 10 * 60_000;
/** The reason of a save whose bytes were deleted here because it could not be sent for too long. */
export const EXPIRED = "expired";
export const putItem = (item: SaveItem) => withStore("items", "readwrite", (s) => request(s.put(item)).then(() => undefined));
export const getItem = (id: string) => withStore("items", "readonly", (s) => request(s.get(id)).then((v) => (v as SaveItem | undefined) ?? null));
export const listItems = () => withStore("items", "readonly", (s) => request(s.getAll()).then((v) => (v as SaveItem[]).sort((a, b) => b.createdAt - a.createdAt)));
export const listByState = (state: SaveItem["state"]) => withStore("items", "readonly", (s) => request(s.index("by_state").getAll(state)).then((v) => v as SaveItem[]));
/** Reads the row, decides and writes in one transaction, so nobody can change it in between.
 *  Returns the new row, or null when there is no row or nothing to change about it. */
export async function changeItem(id: string, change: (cur: SaveItem) => Partial<SaveItem> | null): Promise<SaveItem | null> {
  return withStore("items", "readwrite", async (s) => {
    const cur = (await request(s.get(id))) as SaveItem | undefined;
    const patch = cur ? change(cur) : null;
    if (!cur || !patch) return null;
    const next = { ...cur, ...patch, updatedAt: Math.max(Date.now(), cur.updatedAt + 1) };
    await request(s.put(next)); return next;
  });
}
export const updateItem = (id: string, patch: Partial<SaveItem>) => changeItem(id, () => patch);
/** Notes that the person knows about these refusals: all of them or, when the background is
 *  stopped halfway, none. One that is being tried again meanwhile is left alone. */
export const markTold = (ids: string[], now: number) => withStore("items", "readwrite", async (s) => {
  for (const id of ids) {
    const cur = (await request(s.get(id))) as SaveItem | undefined;
    if (cur?.state === "failed" && cur.toldAt === 0) await request(s.put({ ...cur, toldAt: now }));
  }
});
/** A new capture and its bytes. Together, so that neither a full disk nor a stopped background
 *  leaves a row behind that looks like a save and has nothing to send. */
export const putCapture = (item: SaveItem, blob: Blob) => withStores(["items", "blobs"], "readwrite", (s) => {
  s.items.put(item); s.blobs.put({ id: item.id, blob });
});
export const deleteItem = (id: string) => withStore("items", "readwrite", (s) => request(s.delete(id)).then(() => undefined));
/** Only the bytes, which the tests need. A capture is stored with putCapture. */
export const putBlob = (id: string, blob: Blob) => withStore("blobs", "readwrite", (s) => request(s.put({ id, blob })).then(() => undefined));
export const getBlob = (id: string) => withStore("blobs", "readonly", (s) => request(s.get(id)).then((v) => (v as { blob: Blob } | undefined)?.blob ?? null));
export const deleteBlob = (id: string) => withStore("blobs", "readwrite", (s) => request(s.delete(id)).then(() => undefined));
export async function requeueUploading(now: number): Promise<number> {
  const stuck = (await listByState("uploading")).filter((i) => now - i.updatedAt > UPLOAD_STALE_MS);
  let requeued = 0;
  // Looked at again on the way: after a sleep the result of the upload can arrive at this very moment.
  for (const i of stuck) if (await changeItem(i.id, (cur) => (cur.state === "uploading" ? { state: "queued", nextAttemptAt: now } : null))) requeued++;
  return requeued;
}
export async function sweepItems(now: number): Promise<{ itemsDeleted: number; blobsDeleted: number; itemsFailed: number; itemsRequeued: number }> {
  let itemsDeleted = 0, blobsDeleted = 0, itemsFailed = 0, itemsRequeued = 0;
  for (const i of await listItems()) {
    const old = now - i.createdAt > ITEM_RETENTION_MS;
    // What was never saved does not go without a word: the row stays a week longer and says so.
    const givenUp = i.state === "failed" ? now - i.updatedAt > FAILED_BLOB_RETENTION_MS : old && i.state !== "done";
    if (givenUp && (await getBlob(i.id))) {
      if (await changeItem(i.id, (cur) => (cur.state === i.state && cur.updatedAt === i.updatedAt ? { state: "failed", message: EXPIRED, toldAt: 0 } : null))) { await deleteBlob(i.id); blobsDeleted++; }
      continue;
    }
    if (old && !(i.message === EXPIRED && now - i.updatedAt <= FAILED_BLOB_RETENTION_MS)) { await deleteBlob(i.id); await deleteItem(i.id); itemsDeleted++; continue; }
    if (i.state === "captured" && now - i.createdAt > CAPTURE_STALE_MS) {
      // A capture that never got enqueued but still has its bytes is work, not garbage.
      if (await getBlob(i.id)) { await updateItem(i.id, { state: "queued", nextAttemptAt: now }); itemsRequeued++; }
      else { await updateItem(i.id, { state: "failed", message: "Capture is gone", toldAt: 0 }); itemsFailed++; }
    }
  }
  // Both lists at the same moment: a capture made between two readings would have bytes and no row.
  const [items, blobKeys] = await withStores(["items", "blobs"], "readonly", (s) => Promise.all([request(s.items.getAll()), request(s.blobs.getAllKeys())]));
  // A save that went out needs its bytes no more. They are still here when deleting them failed.
  const remainingIds = new Set((items as SaveItem[]).filter((i) => i.state !== "done").map((i) => i.id));
  for (const key of blobKeys as string[]) {
    if (!remainingIds.has(key)) { await deleteBlob(key); blobsDeleted++; }
  }
  return { itemsDeleted, blobsDeleted, itemsFailed, itemsRequeued };
}

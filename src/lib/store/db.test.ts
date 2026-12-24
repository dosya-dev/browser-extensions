// @vitest-environment node
import { describe, it, expect } from "vitest";
import { StorageError, openDb, withStores } from "./db";
import { getItem, listItems, putItem } from "./items";
import type { SaveItem } from "../messages";
const row = (id: string): SaveItem => ({ id, filename: "f", state: "queued", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "w", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: null, message: null, attempts: 0, nextAttemptAt: 0 });
/** A database whose disk is full or whose profile is damaged answers every open like this. */
const broken = { open() { const r: { error?: unknown; onerror?: () => void } = {}; queueMicrotask(() => { r.error = new DOMException("Internal error opening backing store for indexedDB.open.", "UnknownError"); r.onerror?.(); }); return r; } } as unknown as IDBFactory;

describe("the extension's database", () => {
  it("is opened again after an attempt that failed", async () => {
    const working = globalThis.indexedDB;
    globalThis.indexedDB = broken;
    await expect(listItems()).rejects.toBeInstanceOf(StorageError);
    await expect(listItems()).rejects.toBeInstanceOf(StorageError);
    globalThis.indexedDB = working;
    await putItem(row("a"));
    expect((await listItems()).map((i) => i.id)).toEqual(["a"]);
  });
  it("is opened again when the browser closed it", async () => {
    await putItem(row("a"));
    (await openDb()).close(); // without a close event, as after a crash of the storage process
    expect((await getItem("a"))?.id).toBe("a");
  });
  it("is opened again after the browser announced that it closed it", async () => {
    await putItem(row("a"));
    const db = await openDb();
    db.close(); (db as unknown as { onclose?: () => void }).onclose?.();
    expect(await openDb()).not.toBe(db);
    expect((await getItem("a"))?.id).toBe("a");
  });
  it("writes to several stores together or not at all", async () => {
    await expect(withStores(["items", "blobs"], "readwrite", (s) => { s.items.put(row("a")); throw new Error("stopped halfway"); })).rejects.toBeInstanceOf(StorageError);
    expect(await listItems()).toEqual([]);
    await withStores(["items", "blobs"], "readwrite", (s) => { s.items.put(row("a")); s.blobs.put({ id: "a", blob: new Blob(["x"]) }); });
    expect((await listItems()).map((i) => i.id)).toEqual(["a"]);
  });
});

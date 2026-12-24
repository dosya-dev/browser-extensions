const NAME = "savetodosya"; const VERSION = 1;
type StoreName = "items" | "blobs" | "auth" | "prefs";
/** The browser's database would not open, read or write. Neither the page nor the network is to
 *  blame for that, so it has a type of its own to be told apart by. */
export class StorageError extends Error {}
let dbPromise: Promise<IDBDatabase> | null = null;
export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const items = db.createObjectStore("items", { keyPath: "id" });
      items.createIndex("by_state", "state"); items.createIndex("by_createdAt", "createdAt");
      db.createObjectStore("blobs", { keyPath: "id" });
      db.createObjectStore("auth", { keyPath: "key" });
      db.createObjectStore("prefs", { keyPath: "key" });
    };
    req.onsuccess = () => { req.result.onclose = forget; resolve(req.result); };
    req.onerror = () => reject(req.error);
  });
  // Neither a failed attempt nor a connection that the browser closed is kept: a full disk has
  // room again later, and the next call should find out.
  function forget() { if (dbPromise === opening) dbPromise = null; }
  opening.catch(forget);
  dbPromise = opening;
  return opening;
}
/** Test hook: forget the cached connection (vitest replaces indexedDB per test). */
export function resetDbForTests(): void { dbPromise = null; }
export function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
/** One transaction over several stores: all of it happens, or nothing. The background can be
 *  stopped at any moment, so what belongs together is written together. */
export async function withStores<N extends StoreName, T>(names: N[], mode: IDBTransactionMode, fn: (stores: Record<N, IDBObjectStore>) => Promise<T> | T): Promise<T> {
  try {
    let db = await openDb();
    let t: IDBTransaction;
    try { t = db.transaction(names, mode); }
    catch { dbPromise = null; db = await openDb(); t = db.transaction(names, mode); } // closed without a word
    const ended = new Promise<void>((resolve, reject) => { t.oncomplete = () => resolve(); t.onabort = () => reject(t.error); });
    let result: T;
    try { result = await fn(Object.fromEntries(names.map((n) => [n, t.objectStore(n)])) as Record<N, IDBObjectStore>); }
    catch (e) {
      ended.catch(() => undefined);
      try { t.abort(); } catch { /* it has ended already */ }
      throw e;
    }
    await ended;
    return result;
  } catch (e) { throw e instanceof StorageError ? e : new StorageError(String(e)); }
}
export const withStore = <T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => Promise<T> | T): Promise<T> =>
  withStores([store], mode, (s) => fn(s[store]));

// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { IDBObjectStore } from "fake-indexeddb";
import { createHandlers } from "./handlers";
import { loadTokens, replaceTokens, saveTokens, signInAs } from "../store/auth-store";
import { getDestination, getRecentFolders, setDestination } from "../store/prefs";
import { withStore, request } from "../store/db";
import { listItems, putItem } from "../store/items";
import { peekBlocked, takeBlocked } from "../permissions";
import type { PopupState, SaveItem } from "../messages";
const PNG = "data:image/png;base64,iVBORw0KGgo=";
function ctx(over: Partial<Parameters<typeof createHandlers>[0]> = {}) {
  const ticks: number[] = [];
  return {
    client: { fetch: vi.fn(), json: vi.fn() } as never,
    refresher: { refresh: vi.fn(async () => "new") },
    runner: { tick: vi.fn(async () => { ticks.push(1); }), recoverOnStartup: vi.fn(async () => 0), running: new Set<string>() },
    now: () => 1_000_000,
    captureTab: async () => PNG,
    activeTab: async () => ({ id: 1, title: "Page", url: "https://p" }),
    askPage: async () => ({ text: "sel", title: "Page", url: "https://p" }),
    fetchImage: async () => { throw new Error("no"); },
    fetchViaPage: async () => { throw new Error("no"); },
    notify: vi.fn(async () => {}),
    setBadge: vi.fn(async () => {}),
    startSignIn: vi.fn(async () => ({ ok: true as const })),
    ticks,
    ...over,
  };
}
const dest = { workspaceId: "ws", workspaceName: "P", folderId: "fo", folderName: "F" };
describe("background handlers", () => {
  it("initializes the signed-in destination before the first capture so the folder picker can open", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    const c = ctx();
    vi.mocked(c.client.json).mockResolvedValue({ workspaces: [{ id: "ws", name: "Personal", e2ee_mode: 0 }] });
    const state = await createHandlers(c).handle({ type: "get-state" }) as import("../messages").PopupState;
    expect(state.destination).toEqual({ workspaceId: "ws", workspaceName: "Personal", folderId: null, folderName: "Personal" });
    expect(await listItems()).toEqual([]);
  });
  it("counts every save of today, also those the popup does not list", async () => {
    const now = new Date(2026, 9, 7, 15).getTime();
    const row = (id: string, over: Partial<SaveItem>): SaveItem => ({ id, filename: id, state: "done", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: now, updatedAt: now, fileId: "f", message: null, attempts: 0, nextAttemptAt: 0, ...over });
    for (let i = 0; i < 14; i++) await putItem(row(`today-${i}`, {}));
    await putItem(row("captured yesterday, sent today", { createdAt: now - 86_400_000 }));
    await putItem(row("yesterday", { createdAt: now - 86_400_000, updatedAt: now - 86_400_000 }));
    await putItem(row("waits", { state: "queued" }));
    const state = await createHandlers(ctx({ now: () => now })).handle({ type: "get-state" }) as PopupState;
    expect(state.savedToday).toBe(15);
  });
  it("does not fetch or initialize a destination while signed out", async () => {
    const c = ctx();
    const state = await createHandlers(c).handle({ type: "get-state" }) as import("../messages").PopupState;
    expect(state.destination).toBeNull();
    expect(c.client.json).not.toHaveBeenCalled();
  });
  it("preserves the chosen destination when reopening the popup", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    await setDestination(dest);
    const c = ctx();
    const state = await createHandlers(c).handle({ type: "get-state" }) as import("../messages").PopupState;
    expect(state.destination).toEqual(dest);
    expect(c.client.json).not.toHaveBeenCalled();
  });
  it("a first save that finds no folder says whether dosya did not answer or there is no workspace", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    const json = vi.fn(async (): Promise<unknown> => { throw new Error("Failed to fetch"); });
    const h = createHandlers(ctx({ client: { fetch: vi.fn(), json } as never }));
    expect(await h.handle({ type: "save-screenshot" })).toEqual({ ok: false, error: "no-answer" });
    expect(await h.handle({ type: "save-selection" })).toEqual({ ok: false, error: "no-answer" });
    expect(await h.saveImage("https://cdn.x.com/a.jpg", { id: 1, title: "Page", url: "https://p" })).toEqual({ ok: false, error: "no-answer" });
    expect(await h.handle({ type: "get-state" })).toMatchObject({ signedIn: true, destination: null });
    json.mockResolvedValue({ workspaces: [] });
    expect(await h.handle({ type: "save-screenshot" })).toEqual({ ok: false, error: "no-workspace" });
    expect(await listItems()).toEqual([]);
  });
  it("a first save that finds the session over leaves it to the sign-in page to say so", async () => {
    const pair = { accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } };
    await saveTokens(pair);
    const json = vi.fn(async () => { await replaceTokens(pair, null); throw new Error("API 401"); });
    expect(await createHandlers(ctx({ client: { fetch: vi.fn(), json } as never })).handle({ type: "save-screenshot" })).toEqual({ ok: false, error: "signed-out" });
  });
  it("signed out: a save is refused with signed-out, nothing stored, sign-in started", async () => {
    const c = ctx(); const h = createHandlers(c);
    expect(await h.handle({ type: "save-screenshot" })).toEqual({ ok: false, error: "signed-out" });
    expect(await listItems()).toEqual([]); expect(c.startSignIn).toHaveBeenCalled();
  });
  it("save-selection reports no-page when the page cannot be reached, and stores nothing", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    const c = ctx({ askPage: async () => { throw new Error("no receiver"); } });
    expect(await createHandlers(c).handle({ type: "save-selection" })).toEqual({ ok: false, error: "no-page" });
    expect(await listItems()).toEqual([]);
  });
  it("a capture that cannot be stored is not blamed on the page, and leaves no half of itself behind", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    const put = IDBObjectStore.prototype.put;
    const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore["put"]>) {
      if (this.name === "blobs") throw new DOMException("The disk is full", "QuotaExceededError");
      return put.apply(this, a);
    });
    try {
      const h = createHandlers(ctx());
      expect(await h.handle({ type: "save-screenshot" })).toEqual({ ok: false, error: "not-stored" });
      expect(await h.handle({ type: "save-selection" })).toEqual({ ok: false, error: "not-stored" });
      expect(await listItems()).toEqual([]);
    } finally { full.mockRestore(); }
  });
  it("sign-in guard: a fresh pending record blocks relaunch; a stale one allows it", async () => {
    const c = ctx(); const h = createHandlers(c);
    await fakeBrowser.storage.session.set({ pendingPkce: { verifier: "v".repeat(64), state: "s".repeat(32), client: "chrome", startedAt: Date.now() } });
    await h.handle({ type: "save-screenshot" });
    await h.handle({ type: "save-screenshot" });
    expect(c.startSignIn).toHaveBeenCalledTimes(0);
    await fakeBrowser.storage.session.set({ pendingPkce: { verifier: "v".repeat(64), state: "s".repeat(32), client: "chrome", startedAt: Date.now() - 6 * 60_000 } });
    await h.handle({ type: "save-screenshot" });
    expect(c.startSignIn).toHaveBeenCalledTimes(1);
  });
  it("the sign-in button works again after its tab was closed without an answer", async () => {
    let finish!: (r: { ok: boolean }) => void;
    const c = ctx({ startSignIn: vi.fn(() => new Promise<{ ok: boolean }>((r) => { finish = r; })) }); const h = createHandlers(c);
    const first = h.handle({ type: "sign-in" });
    await fakeBrowser.storage.session.set({ pendingPkce: { verifier: "v".repeat(64), state: "s".repeat(32), client: "chrome", startedAt: Date.now() } });
    expect(await h.handle({ type: "sign-in" }), "a second click while the window opens").toEqual({ ok: true });
    expect(c.startSignIn).toHaveBeenCalledTimes(1);
    finish({ ok: true }); await first; // Safari and Firefox: the tab is open, nobody hears when it is closed
    void h.handle({ type: "sign-in" });
    await vi.waitFor(() => expect(c.startSignIn).toHaveBeenCalledTimes(2));
  });
  it("lists what still waits however old it is, and counts what another account would delete", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    const row = (id: string, over: Partial<SaveItem>): SaveItem => ({ id, filename: `${id}.png`, state: "done", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: null, message: null, attempts: 0, nextAttemptAt: 0, ...over });
    for (let n = 0; n < 11; n++) await putItem(row(`new${n}`, { createdAt: 100 + n }));
    await putItem(row("waits", { state: "queued", createdAt: 3 })); await putItem(row("sends", { state: "uploading", createdAt: 4 }));
    await putItem(row("refused", { state: "failed", message: "Signed out", createdAt: 2 }));
    await putItem(row("blocked", { state: "failed", message: "blocked", imageUrl: "https://x/a", createdAt: 1 }));
    await putItem(row("expired", { state: "failed", message: "expired", createdAt: 1 }));
    const state = (await createHandlers(ctx()).handle({ type: "get-state" })) as PopupState;
    expect(state.recent.map((i) => i.id).slice(10).sort()).toEqual(["blocked", "expired", "refused", "sends", "waits"]);
    expect(state.unsent).toBe(3);
  });
  it("signed in: a screenshot is stored, the queue ticks, the badge shows 1", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    const c = ctx(); const h = createHandlers(c);
    expect(await h.handle({ type: "save-screenshot" })).toEqual({ ok: true });
    const items = await listItems(); expect(items).toHaveLength(1); expect(items[0].kind).toBe("screenshot"); expect(items[0].folderId).toBe("fo");
    expect(c.runner.tick).toHaveBeenCalled(); expect(c.setBadge).toHaveBeenCalledWith("1");
  });
  it("a number that cannot be drawn on the icon makes no failure of a stored capture or a finished sign-out", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    const c = ctx({ client: { fetch: vi.fn(async () => new Response("{}")), json: vi.fn() } as never, setBadge: async () => { throw new Error("no window"); } }); const h = createHandlers(c);
    expect(await h.handle({ type: "save-screenshot" })).toEqual({ ok: true });
    expect(await listItems()).toHaveLength(1); expect(c.runner.tick).toHaveBeenCalled();
    expect(await h.handle({ type: "sign-out" })).toEqual({ ok: true });
    expect(await loadTokens()).toBeNull();
  });
  it("get-state reports the user, destination, recent items and counts", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "Firat" } }); await setDestination(dest);
    const base: SaveItem = { id: "1", filename: "f", state: "queued", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: null, message: null, attempts: 0, nextAttemptAt: 9e12 };
    await putItem(base); await putItem({ ...base, id: "2", state: "done", createdAt: 2 });
    const s = await createHandlers(ctx()).handle({ type: "get-state" }) as { signedIn: boolean; user: { name: string }; recent: SaveItem[]; queued: number; waiting: number };
    expect(s.signedIn).toBe(true); expect(s.user.name).toBe("Firat"); expect(s.recent.map((i) => i.id)).toEqual(["2", "1"]); expect(s.queued).toBe(0); expect(s.waiting).toBe(1);
  });
  it("a refused save stays in the list however many saves came after it", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    const base: SaveItem = { id: "refused", filename: "f", state: "failed", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: null, message: "Folder not found", attempts: 0, nextAttemptAt: 0 };
    await putItem(base);
    for (let n = 1; n <= 12; n++) await putItem({ ...base, id: `s${n}`, state: "done", message: null, createdAt: 1 + n });
    const s = await createHandlers(ctx()).handle({ type: "get-state" }) as { recent: SaveItem[] };
    expect(s.recent.map((i) => i.id)).toEqual(["s12", "s11", "s10", "s9", "s8", "s7", "s6", "s5", "s4", "s3", "refused"]);
  });
  it("a very long list of refused saves goes without most of its previews", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    for (let n = 0; n < 60; n++) await putItem({ id: `r${n}`, filename: "f", state: "failed", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: n, updatedAt: n, fileId: null, message: "Folder not found", attempts: 0, nextAttemptAt: 0, thumb: "data:image/jpeg;base64,AQID" });
    const s = await createHandlers(ctx()).handle({ type: "get-state" }) as { recent: SaveItem[] };
    expect(s.recent).toHaveLength(60);
    expect(s.recent.map((i) => !!i.thumb)).toEqual(Array.from({ length: 60 }, (_, n) => n < 50));
  });
  it("copy-link turns days into an absolute expiry", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    const json = vi.fn(async (_path: string, _init?: RequestInit) => ({ link: { url: "https://dosya.dev/s/x" } }));
    const c = ctx({ client: { fetch: vi.fn(), json } as never });
    await putItem({ id: "1", filename: "f", state: "done", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: "file_1", message: null, attempts: 0, nextAttemptAt: 0 });
    expect(await createHandlers(c).handle({ type: "copy-link", itemId: "1", expiresDays: 7 })).toEqual({ url: "https://dosya.dev/s/x" });
    expect(JSON.parse((json.mock.calls[0][1] as RequestInit).body as string)).toEqual({ expires_at: 1_000 + 7 * 86400 });
  });
  it("retry re-queues now and ticks", async () => {
    await putItem({ id: "1", filename: "f", state: "failed", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: null, message: "x", attempts: 3, nextAttemptAt: 0 });
    const c = ctx(); await createHandlers(c).handle({ type: "retry", itemId: "1" });
    expect((await listItems())[0]).toMatchObject({ state: "queued", nextAttemptAt: 1_000_000 }); expect(c.runner.tick).toHaveBeenCalled();
  });
  it("retry from a list that is out of date leaves a saved row and a running upload alone", async () => {
    const base: SaveItem = { id: "1", filename: "f", state: "done", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: 2, updatedAt: 1, fileId: "file_1", message: null, attempts: 0, nextAttemptAt: 0 };
    await putItem(base); await putItem({ ...base, id: "2", state: "uploading", fileId: null, createdAt: 1 });
    const h = createHandlers(ctx());
    await h.handle({ type: "retry", itemId: "1" }); await h.handle({ type: "retry", itemId: "2" });
    expect((await listItems()).map((i) => [i.id, i.state, i.fileId])).toEqual([["1", "done", "file_1"], ["2", "uploading", null]]);
  });
  it("saveImage stores a failed item and remembers the origin when both fetch paths are blocked", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    const c = ctx({ fetchImage: async () => { throw new Error("cors"); }, fetchViaPage: async () => { throw new Error("blocked"); } });
    const h = createHandlers(c);
    const r = await h.saveImage("https://cdn.x.com/a.jpg", { id: 1, title: "Page", url: "https://p" });
    expect(r).toEqual({ ok: false, error: "blocked" });
    const items = await listItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "image", state: "failed", message: "blocked", imageUrl: "https://cdn.x.com/a.jpg", sourceUrl: "https://p", sourceTitle: "Page", bytes: 0, sha256: "", workspaceId: "ws", folderId: "fo" });
    expect(await takeBlocked(["https://cdn.x.com/*"])).toEqual(["https://cdn.x.com/*"]);
  });
  it("retry on a blocked image item re-runs the image capture, not the upload", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    await putItem({ id: "1", filename: "a.jpg", state: "failed", kind: "image", sourceUrl: "https://p", sourceTitle: "Page", workspaceId: "ws", folderId: "fo", folderName: "F", sha256: "", bytes: 0, createdAt: 1, updatedAt: 1, fileId: null, message: "blocked", attempts: 0, nextAttemptAt: 0, imageUrl: "https://cdn.x.com/a.jpg" });
    const c = ctx({ fetchImage: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }) });
    const h = createHandlers(c);
    const r = await h.handle({ type: "retry", itemId: "1" });
    expect(r).toEqual({ ok: true });
    const items = await listItems();
    expect(items).toHaveLength(1);
    expect(items[0].id).not.toBe("1");
    expect(items[0]).toMatchObject({ kind: "image", state: "queued", workspaceId: "ws", folderId: "fo" });
  });
  it("retry on an image that was too large last time fetches it again instead of sending bytes that are not there", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    await putItem({ id: "1", filename: "a.jpg", state: "failed", kind: "image", sourceUrl: "https://p", sourceTitle: "Page", workspaceId: "ws", folderId: "fo", folderName: "F", sha256: "", bytes: 0, createdAt: 1, updatedAt: 1, fileId: null, message: "too-large", attempts: 0, nextAttemptAt: 0, imageUrl: "https://cdn.x.com/a.jpg" });
    const c = ctx({ fetchImage: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }) });
    expect(await createHandlers(c).handle({ type: "retry", itemId: "1" })).toEqual({ ok: true });
    expect((await listItems()).map((i) => [i.state, i.bytes])).toEqual([["queued", 3]]);
  });
  it("a second click on retry while the image is still on its way makes no second file of it", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    await putItem({ id: "1", filename: "a.jpg", state: "failed", kind: "image", sourceUrl: "https://p", sourceTitle: "Page", workspaceId: "ws", folderId: "fo", folderName: "F", sha256: "", bytes: 0, createdAt: 1, updatedAt: 1, fileId: null, message: "blocked", attempts: 0, nextAttemptAt: 0, imageUrl: "https://cdn.x.com/a.jpg" });
    const fetchImage = vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }); });
    const h = createHandlers(ctx({ fetchImage }));
    expect(await Promise.all([h.handle({ type: "retry", itemId: "1" }), h.handle({ type: "retry", itemId: "1" })])).toEqual([{ ok: true }, { ok: true }]);
    expect((await listItems()).map((i) => i.state)).toEqual(["queued"]);
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });
  it("retry on a still-blocked image leaves the row present, failed, and replies blocked", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    await putItem({ id: "1", filename: "a.jpg", state: "failed", kind: "image", sourceUrl: "https://p", sourceTitle: "Page", workspaceId: "ws", folderId: "fo", folderName: "F", sha256: "", bytes: 0, createdAt: 1, updatedAt: 1, fileId: null, message: "blocked", attempts: 0, nextAttemptAt: 0, imageUrl: "https://cdn.x.com/a.jpg" });
    const c = ctx({ fetchImage: async () => { throw new Error("cors"); } });
    const h = createHandlers(c);
    const r = await h.handle({ type: "retry", itemId: "1" });
    expect(r).toEqual({ ok: false, error: "blocked" });
    const items = await listItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "1", state: "failed", message: "blocked", imageUrl: "https://cdn.x.com/a.jpg" });
    // The popup asks for the permission again, also when it was declined the first time.
    expect(await peekBlocked()).toEqual(["https://cdn.x.com/*"]);
  });
  it("retry on an image that the site refuses although it is allowed does not ask to allow it again", async () => {
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } }); await setDestination(dest);
    await putItem({ id: "1", filename: "a.jpg", state: "failed", kind: "image", sourceUrl: "https://p", sourceTitle: "Page", workspaceId: "ws", folderId: "fo", folderName: "F", sha256: "", bytes: 0, createdAt: 1, updatedAt: 1, fileId: null, message: "blocked", attempts: 0, nextAttemptAt: 0, imageUrl: "https://cdn.x.com/a.jpg" });
    const isAllowed = vi.fn(async () => true);
    const h = createHandlers(ctx({ fetchImage: async () => new Response("no hotlinks", { status: 403 }), isAllowed }));
    expect(await h.handle({ type: "retry", itemId: "1" })).toEqual({ ok: false, error: "blocked" });
    expect(isAllowed).toHaveBeenCalledWith("https://cdn.x.com/a.jpg");
    expect(await peekBlocked()).toEqual([]);
  });

});

describe("the save flight is primed while the click's grant is live", () => {
  // Safari drops the activeTab grant almost as soon as the gesture ends, so a
  // tab reached into only at upload-completion time refuses the injection and
  // the flight is never drawn. Every capture path has to claim its tab up front.
  it("notes the tab and the item for a screenshot", async () => {
    const primed: Array<[number, string]> = [];
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    await setDestination(dest);
    const c = ctx({ primeAnimation: (tabId: number, itemId: string) => { primed.push([tabId, itemId]); } });
    await createHandlers(c).handle({ type: "save-screenshot" });
    expect(primed.length, "primed once").toBe(1);
    expect(primed[0]![0], "the tab the capture came from").toBe(1);
    const items = await listItems();
    expect(primed[0]![1], "the item it belongs to").toBe(items[0]!.id);
  });

  it("notes the tab for a selection too", async () => {
    const primed: Array<[number, string]> = [];
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    await setDestination(dest);
    const c = ctx({ primeAnimation: (tabId: number, itemId: string) => { primed.push([tabId, itemId]); } });
    await createHandlers(c).handle({ type: "save-selection" });
    expect(primed.length).toBe(1);
    expect(primed[0]![0]).toBe(1);
  });
});

describe("signing out while something is still under way", () => {
  const user = { id: "u", email: "e", name: "n" };
  const pair = { accessToken: "a", refreshToken: "r", user };
  const tab = { id: 1, title: "Page", url: "https://p" };
  const silent = { fetch: vi.fn(() => new Promise(() => {})), json: vi.fn() } as never;
  const bytes = () => withStore("blobs", "readonly", (s) => request(s.getAllKeys()));
  /** Something that takes until the test lets it finish. */
  function slow<T>() { let done!: (v: T) => void; const began = vi.fn(() => new Promise<T>((r) => { done = r; })); return { began, done: (v: T) => done(v) }; }

  it("a capture that is ready only then does not stay on this computer", async () => {
    await saveTokens(pair); await setDestination(dest);
    const picture = slow<string>();
    const c = ctx({ client: silent, captureTab: picture.began }); const h = createHandlers(c);
    const saved = h.handle({ type: "save-screenshot" });
    await vi.waitFor(() => expect(picture.began).toHaveBeenCalled());
    expect(await h.handle({ type: "sign-out" })).toEqual({ ok: true });
    picture.done(PNG);
    expect(await saved).toEqual({ ok: false, error: "signed-out" });
    expect(await listItems()).toEqual([]); expect(await bytes()).toEqual([]);
    expect(c.runner.tick).not.toHaveBeenCalled();
  });
  it("neither a picture nor its row goes to the person who has signed in meanwhile", async () => {
    await saveTokens(pair); await setDestination(dest);
    const image = slow<Response>();
    const c = ctx({ client: silent, fetchImage: image.began }); const h = createHandlers(c);
    const open = [h.saveImage("https://cdn.x.com/a.jpg", tab)];
    await vi.waitFor(() => expect(image.began).toHaveBeenCalled());
    await h.handle({ type: "sign-out" }); await signInAs({ ...pair, user: { ...user, id: "v" } });
    image.done(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }));
    expect(await Promise.all(open)).toEqual([{ ok: false, error: "signed-out" }]);
    expect(await listItems()).toEqual([]); expect(await bytes()).toEqual([]);
  });
  it("a picture the site refuses leaves no row for the next person either", async () => {
    await saveTokens(pair); await setDestination(dest);
    const image = slow<{ bytes: Uint8Array; sha256: string; contentType: string }>();
    const h = createHandlers(ctx({ client: silent, fetchViaPage: async () => { await image.began(); throw new Error("blocked"); } }));
    const saved = h.saveImage("https://cdn.x.com/a.jpg", tab);
    await vi.waitFor(() => expect(image.began).toHaveBeenCalled());
    await h.handle({ type: "sign-out" });
    image.done({ bytes: new Uint8Array(), sha256: "", contentType: "" });
    expect(await saved).toEqual({ ok: false, error: "signed-out" });
    expect(await listItems()).toEqual([]); expect(await peekBlocked()).toEqual([]);
  });
  it("a session that ends by itself during a capture keeps the capture for the same person", async () => {
    await saveTokens(pair); await setDestination(dest);
    const picture = slow<string>();
    const h = createHandlers(ctx({ captureTab: picture.began }));
    const saved = h.handle({ type: "save-screenshot" });
    await vi.waitFor(() => expect(picture.began).toHaveBeenCalled());
    await replaceTokens(pair, null);
    picture.done(PNG);
    expect(await saved).toEqual({ ok: true });
    expect((await listItems()).map((i) => i.state)).toEqual(["queued"]);
  });
  it("a first folder that was still being looked up is not chosen for anybody", async () => {
    await saveTokens(pair);
    const list = slow<unknown>();
    const h = createHandlers(ctx({ client: { fetch: silent, json: list.began } as never }));
    const state = h.handle({ type: "get-state" });
    await vi.waitFor(() => expect(list.began).toHaveBeenCalled());
    await signInAs({ ...pair, user: { ...user, id: "v" } });
    list.done({ workspaces: [{ id: "ws", name: "Personal", e2ee_mode: 0 }] });
    await state;
    expect(await getDestination()).toBeNull();
  });
  it("a second window that still shows the popup cannot choose a folder any more", async () => {
    const h = createHandlers(ctx());
    expect(await h.handle({ type: "set-destination", destination: dest })).toEqual({ ok: false, error: "signed-out" });
    expect(await getDestination()).toBeNull(); expect(await getRecentFolders()).toEqual([]);
  });
  it("takes the number off the icon", async () => {
    await saveTokens(pair); await setDestination(dest);
    const c = ctx({ client: silent }); const h = createHandlers(c);
    await h.handle({ type: "save-screenshot" });
    expect(c.setBadge).toHaveBeenLastCalledWith("1");
    await h.handle({ type: "sign-out" });
    expect(c.setBadge).toHaveBeenLastCalledWith("");
    expect(await loadTokens()).toBeNull();
  });
});

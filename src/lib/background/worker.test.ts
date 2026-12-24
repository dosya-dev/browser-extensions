// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { IDBObjectStore } from "fake-indexeddb";
const offscreen = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("../offscreen/manager", () => ({ uploadViaOffscreen: offscreen.upload }));
import background from "../../entrypoints/background";
import { replaceTokens, saveTokens } from "../store/auth-store";
import { getDestination, setDestination, setPendingPkce } from "../store/prefs";
import { getBlob, getItem, listByState, listItems, putBlob, putItem } from "../store/items";
import { resetDbForTests, withStore } from "../store/db";
import { peekBlocked, takeBlocked } from "../permissions";
import { MENU } from "./menus";
import type { PopupState, SaveItem } from "../messages";

vi.setConfig({ testTimeout: 60_000 });
const MIN = 60_000;
const user = { id: "u", email: "e", name: "n" };
const dest = { workspaceId: "ws", workspaceName: "P", folderId: "fo", folderName: "F" };
const item = (id: string, over: Partial<SaveItem> = {}): SaveItem => ({ id, filename: `${id}.png`, state: "queued", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: Date.now(), updatedAt: Date.now(), fileId: null, message: null, attempts: 0, nextAttemptAt: 0, ...over });
const wait = async (id: string, over: Partial<SaveItem> = {}) => { await putItem(item(id, over)); await putBlob(id, new Blob(["x"])); };

/** What the fake browser is missing or, for Safari and Firefox, has to be without. */
const api = fakeBrowser as unknown as Record<string, unknown>;
const complete = { offscreen: api.offscreen, notifications: api.notifications };
let notices: Array<{ id: string; title: string; message: string }>;
let create: ReturnType<typeof vi.fn>;
let menu: { addListener: ReturnType<typeof vi.fn> }, keys: { addListener: ReturnType<typeof vi.fn> };
/** Chrome and Edge upload in an offscreen document, Firefox and Safari in the background itself. */
function browserIs(name: "chrome" | "firefox" | "safari") {
  api.offscreen = name === "chrome" ? {} : undefined;
  api.notifications = name === "safari" ? undefined : { create };
}
/** Starts the background as the browser does at every wake. A stopped one takes its listeners with it. */
function wake() {
  for (const e of [fakeBrowser.runtime.onMessage, fakeBrowser.runtime.onStartup, fakeBrowser.alarms.onAlarm]) (e as unknown as { removeAllListeners(): void }).removeAllListeners();
  (background as unknown as { main(): void }).main();
}
const alarm = (name: string) => fakeBrowser.alarms.onAlarm.trigger({ name, scheduledTime: 0 } as never);
const say = <T>(m: unknown) => fakeBrowser.runtime.sendMessage(m) as Promise<T>;
/** A click in the right-click menu, and the keyboard shortcut. */
const click = (menuItemId: string) => menu.addListener.mock.calls.at(-1)![0]({ menuItemId, srcUrl: "https://cdn.x.com/a.png" }, { id: 1, title: "Page", url: "https://p" });
const press = () => keys.addListener.mock.calls.at(-1)![0]("save-default");
const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 10 });
/** Long enough for anything that is still under way in the background to show itself. */
const quiet = () => new Promise((r) => setTimeout(r, 60));
const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

beforeEach(async () => {
  notices = [];
  create = vi.fn(async (...a: unknown[]) => {
    const [id, o] = (a.length > 1 ? a : ["", a[0]]) as [string, { title: string; message: string }];
    notices.push({ id, title: o.title, message: o.message });
    return id;
  });
  menu = { addListener: vi.fn() }; keys = { addListener: vi.fn() };
  Object.assign(api, {
    contextMenus: { removeAll: vi.fn(async () => {}), create: vi.fn(), onClicked: menu },
    commands: { onCommand: keys }, scripting: { executeScript: vi.fn(async () => []) },
  });
  offscreen.upload.mockReset();
  browserIs("firefox");
  await saveTokens({ accessToken: "a", refreshToken: "r", user });
  await setDestination(dest);
});
afterEach(() => { Object.assign(api, complete); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a database that cannot be opened", () => {
  const working = () => globalThis.indexedDB;
  const broken = { open() { throw new DOMException("Internal error opening backing store for indexedDB.open.", "UnknownError"); } } as unknown as IDBFactory;

  it("is said as what it is, and everything works again as soon as it opens", async () => {
    const good = working();
    globalThis.indexedDB = broken; resetDbForTests();
    wake();
    await quiet();
    expect(await say({ type: "get-state" })).toEqual({ ok: false, error: "not-stored" });
    expect(await say({ type: "save-screenshot" })).toEqual({ ok: false, error: "not-stored" });
    await alarm("queue-tick"); await alarm("sweep"); await quiet();
    globalThis.indexedDB = good;
    expect(await say<PopupState>({ type: "get-state" })).toMatchObject({ signedIn: true, user });
  });
});

describe("a capture that came to nothing before there was a row for it", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgo=";
  const said = () => notices.map((n) => `${n.title} | ${n.message}`);

  it("is told with its own reason after a right-click and after the shortcut", async () => {
    wake();
    const capture = vi.spyOn(fakeBrowser.tabs, "captureVisibleTab").mockRejectedValue(new Error("Cannot access contents of the page"));
    vi.spyOn(fakeBrowser.tabs, "sendMessage").mockRejectedValue(new Error("Receiving end does not exist"));
    click(MENU.screenshot);
    await until(() => expect(said()).toEqual(["Could not save | This page cannot be captured"]));
    press();
    await until(() => expect(said()).toHaveLength(2));
    expect(said()[1]).toBe("Could not save | This page cannot be captured");
    capture.mockImplementation((async () => PNG) as never);
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore["put"]>) {
      if (this.name === "blobs") throw new DOMException("The disk is full", "QuotaExceededError");
      return put.apply(this, a);
    });
    click(MENU.screenshot);
    await until(() => expect(said()[2]).toBe("Could not save | The capture could not be stored on this computer; check its free space"));
    expect(await listItems()).toEqual([]);
  });
  it("of an image the site protects is told once, and the queue does not tell it a second time", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    vi.spyOn(fakeBrowser.tabs, "connect").mockImplementation(() => { throw new Error("no page"); });
    wake();
    click(MENU.image);
    await until(() => expect(said()).toEqual(["Could not save | This site blocks saving; allow it in the popup"]));
    await alarm("queue-tick"); await quiet(); wake(); await quiet();
    expect(said()).toHaveLength(1);
    expect((await listItems()).map((i) => [i.state, i.message])).toEqual([["failed", "blocked"]]);
  });
});

describe("another try at an image the site protects", () => {
  it("brings the question back after a Not now, but not once the site is allowed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no hotlinks", { status: 403 })));
    await putItem(item("a", { state: "failed", message: "blocked", bytes: 0, imageUrl: "https://cdn.x.com/a.png" }));
    wake();
    const contains = vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation((async () => false) as never);
    expect(await say({ type: "retry", itemId: "a" })).toEqual({ ok: false, error: "blocked" });
    expect(await takeBlocked(["https://cdn.x.com/*"])).toEqual(["https://cdn.x.com/*"]);
    contains.mockImplementation((async () => true) as never);
    expect(await say({ type: "retry", itemId: "a" })).toEqual({ ok: false, error: "blocked" });
    expect(await peekBlocked()).toEqual([]);
    expect(contains).toHaveBeenCalledWith({ origins: ["https://cdn.x.com/*"] });
  });
});

describe("a session that the server has ended", () => {
  const ended = () => answer(401, {});
  const signIn = async (id: string) => {
    await setPendingPkce({ verifier: "v", state: "s", client: "chrome", startedAt: Date.now() });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.includes("/exchange") ? answer(200, { access_token: "a2", refresh_token: "r2", user: { ...user, id } }) : answer(201, { file: { id: "file_1" } }))));
    expect(await say({ type: "extension-callback", code: "c", state: "s" })).toEqual({ ok: true });
  };
  const states = async () => (await listItems()).map((i) => `${i.id} ${i.state}`).sort();
  const gone = (n: { title: string }) => n.title === "Signed out of dosya";

  for (const name of ["firefox", "chrome"] as const) {
    it(`is said once, and what waits is kept for the same person (${name})`, async () => {
      browserIs(name);
      // The offscreen document asks the background to renew the tokens, then gives up.
      offscreen.upload.mockImplementation(async () => ((await say<{ accessToken: string | null }>({ type: "token-expired" })).accessToken ? { kind: "done", fileId: "file_1" } : { kind: "failed", message: "Signed out" }));
      vi.stubGlobal("fetch", vi.fn(async () => ended()));
      for (const [n, id] of ["a", "b", "c", "d"].entries()) await wait(id, { createdAt: Date.now() - 1000 + n });
      wake();
      await until(() => expect(notices.filter(gone)).toEqual([expect.objectContaining({ message: "Sign in again from the popup" })]));
      await until(() => expect(notices.filter((n) => !gone(n)).map((n) => n.message).sort()).toEqual(["a.png: Signed out", "b.png: Signed out"]));
      for (let n = 0; n < 4; n++) { await alarm("queue-tick"); await quiet(); }
      expect(await states(), "only the two that were under way were refused").toEqual(["a failed", "b failed", "c queued", "d queued"]);
      expect(notices).toHaveLength(3);
      offscreen.upload.mockResolvedValue({ kind: "done", fileId: "file_1" });
      await signIn("u");
      await until(async () => expect(await states()).toEqual(["a failed", "b failed", "c done", "d done"]));
    });
  }

  it("leaves nothing for another person, not even the number on the icon", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ended()));
    for (const id of ["a", "b", "c", "d"]) await wait(id);
    wake();
    await until(async () => expect(await fakeBrowser.action.getBadgeText({})).toBe("2"));
    await quiet();
    await signIn("v");
    expect(await states()).toEqual([]);
    expect(await fakeBrowser.action.getBadgeText({})).toBe("");
    expect(await say<PopupState>({ type: "get-state" })).toMatchObject({ signedIn: true, recent: [], destination: null });
  });

  it("never sends an upload that outlived a sign-out with the next person's sign-in, nor speaks of it", async () => {
    let giveUp!: () => void;
    const uploads: (string | null)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/exchange")) return answer(200, { access_token: "av", refresh_token: "rv", user: { ...user, id: "v" } });
      if (url.includes("/logout")) return answer(200, {});
      if (url.includes("/refresh")) return answer(200, { access_token: "av2", refresh_token: "rv2" });
      if (init?.method !== "PUT") return answer(200, { workspaces: [] });
      uploads.push(new Headers(init.headers).get("Authorization"));
      if (uploads.length > 1) return answer(201, { file: { id: "file_1" } });
      return new Promise<Response>((r) => { giveUp = () => r(ended()); });
    }));
    await wait("a");
    wake();
    await until(() => expect(giveUp).toBeTypeOf("function"));
    expect(await say({ type: "sign-out" })).toEqual({ ok: true });
    await setPendingPkce({ verifier: "v", state: "s", client: "chrome", startedAt: Date.now() });
    expect(await say({ type: "extension-callback", code: "c", state: "s" })).toEqual({ ok: true });
    giveUp();
    await quiet(); await quiet();
    expect(uploads).toEqual(["Bearer a"]);
    expect(notices).toEqual([]);
  });

  it("says nothing about a file that was saved after its person signed out", async () => {
    for (const name of ["firefox", "chrome"] as const) {
      browserIs(name);
      let saved!: () => void;
      offscreen.upload.mockImplementation(() => new Promise((r) => { saved = () => r({ kind: "done", fileId: "file_1" }); }));
      vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/logout") ? Promise.resolve(answer(200, {})) : new Promise((r) => { saved = () => r(answer(201, { file: { id: "file_1" } })); }))));
      await saveTokens({ accessToken: "a", refreshToken: "r", user });
      await wait("a");
      wake();
      await until(() => expect(saved).toBeTypeOf("function"));
      expect(await say({ type: "sign-out" })).toEqual({ ok: true });
      saved();
      await quiet();
      expect(notices, name).toEqual([]);
    }
  });

  it("is not said after the person signed out", async () => {
    let refuse!: () => void;
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/refresh") ? new Promise((r) => { refuse = () => r(ended()); }) : Promise.resolve(url.includes("/logout") ? answer(200, {}) : ended()))));
    await wait("a");
    wake();
    await until(() => expect(refuse).toBeTypeOf("function"));
    expect(await say({ type: "sign-out" })).toEqual({ ok: true });
    refuse();
    await quiet();
    expect(notices).toEqual([]);
    expect(await say<PopupState>({ type: "get-state" })).toMatchObject({ signedIn: false, user: null, recent: [] });
  });
});

describe("what was still being written during a sign-out", () => {
  const caches = { "folders:ws": { folders: [], cachedAt: 1 }, blockedOrigins: ["https://cdn.x.com/*"] };
  const here = async () => ({ rows: (await listItems()).map((i) => i.id), bytes: !!(await getBlob("late")), folder: (await getDestination())?.folderId ?? null, caches: Object.keys(await fakeBrowser.storage.local.get(null)).sort() });
  /** As when the browser stops the background between storing a capture and asking whose it is. */
  const late = async () => { await wait("late"); await setDestination(dest); await fakeBrowser.storage.local.set(caches); };

  it("is gone after the next start of the background", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, {})));
    wake();
    expect(await say({ type: "sign-out" })).toEqual({ ok: true });
    await late();
    wake();
    await until(async () => expect(await here()).toEqual({ rows: [], bytes: false, folder: null, caches: [] }));
  });
  it("is not mistaken for the captures of a person whose session ended by itself, or of one nobody knows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(401, {})));
    await late(); const before = await here();
    await replaceTokens({ accessToken: "a", refreshToken: "r", user }, null);
    wake(); await quiet();
    expect(await here()).toEqual(before);
    await withStore("auth", "readwrite", (s) => { s.clear(); }); // what an older version left
    wake(); await quiet();
    expect(await here()).toEqual(before);
  });
});

describe("a save the server refuses", () => {
  const refused = () => answer(413, { error: "File is larger than your plan allows" });

  it("is told once, with the file name and the reason", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refused()));
    await wait("a");
    wake();
    await until(() => expect(notices).toEqual([{ id: expect.any(String), title: "Could not save", message: "a.png: File is larger than your plan allows" }]));
    await alarm("queue-tick"); await alarm("sweep"); await quiet();
    wake(); await quiet();
    expect(notices).toHaveLength(1);
  });

  it("is told once when the offscreen document's answer arrives by both of its ways", async () => {
    browserIs("chrome");
    await wait("a");
    offscreen.upload.mockImplementation(async (i: SaveItem) => {
      void say({ type: "upload-failed", itemId: i.id, status: -1, message: "Folder not found", retryAfterS: null });
      return { kind: "failed", message: "Folder not found" };
    });
    wake();
    await until(() => expect(notices.map((n) => n.message)).toEqual(["a.png: Folder not found"]));
    await quiet();
    expect(notices).toHaveLength(1);
    expect(await getItem("a")).toMatchObject({ state: "failed", message: "Folder not found" });
  });

  it("is told by the message alone when the background was stopped during the upload", async () => {
    browserIs("chrome");
    await wait("a", { state: "uploading" });
    wake();
    await say({ type: "upload-failed", itemId: "a", status: -1, message: "Folder not found", retryAfterS: null });
    await until(() => expect(notices.map((n) => n.message)).toEqual(["a.png: Folder not found"]));
  });

  it("is told at the next start when the background was stopped before it could say so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refused()));
    await wait("a");
    create.mockImplementationOnce(() => new Promise(() => {})); // stopped right here
    wake();
    await until(async () => expect((await getItem("a"))?.state).toBe("failed"));
    await quiet();
    expect(notices).toEqual([]);
    wake();
    await until(() => expect(notices.map((n) => n.message)).toEqual(["a.png: File is larger than your plan allows"]));
  });

  it("is told again when the person tried it again and it was refused again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refused()));
    await wait("a");
    wake();
    await until(() => expect(notices).toHaveLength(1));
    await quiet();
    await say({ type: "retry", itemId: "a" });
    await until(() => expect(notices).toHaveLength(2));
    expect(new Set(notices.map((n) => n.id)).size, "one notice per file on the screen").toBe(1);
  });

  it("says nothing while the save will be tried again by itself", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(429, {}, { "Retry-After": "30" })));
    await wait("a");
    wake();
    await until(async () => expect(await getItem("a")).toMatchObject({ state: "queued", message: "Rate limited" }));
    await alarm("queue-tick"); await quiet();
    expect(notices).toEqual([]);
  });

  it("two hundred at once end in one summary instead of two hundred notices", async () => {
    browserIs("chrome");
    const ids = Array.from({ length: 200 }, (_, n) => `f${n}`);
    for (const id of ids) await putItem(item(id, { state: "uploading" }));
    wake();
    for (const itemId of ids) void say({ type: "upload-failed", itemId, status: -1, message: "Storage full", retryAfterS: null });
    await until(() => expect(notices.at(-1)?.message).toMatch(/^\d+ files were not saved\. Open Save to dosya to see why\.$/));
    await until(async () => expect((await listByState("failed"))).toHaveLength(200));
    await quiet();
    expect(notices.length).toBeLessThanOrEqual(4);
    // Those that came after the summary are told too, once the person has had a break.
    const later = Date.now() + 11 * MIN;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    const before = notices.length;
    await alarm("queue-tick");
    await until(async () => expect((await listByState("failed")).filter((i) => !i.toldAt), "nobody is left out").toEqual([]));
    await alarm("queue-tick"); await quiet();
    expect(notices.length - before).toBeLessThanOrEqual(1);
  });

  it("is told at a later alarm when it came during the quiet time after a summary", async () => {
    const refusal = { state: "failed", message: "Folder not found", toldAt: 0 } as const;
    for (const id of ["a", "b", "c", "d"]) await putItem(item(id, refusal));
    wake();
    await until(() => expect(notices.map((n) => n.message)).toEqual(["4 files were not saved. Open Save to dosya to see why."]));
    await quiet();
    await putItem(item("e", refusal));
    await alarm("queue-tick"); await quiet();
    expect(notices).toHaveLength(1);
    const later = Date.now() + 11 * MIN;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    await alarm("queue-tick");
    await until(() => expect(notices.slice(1).map((n) => n.message)).toEqual(["e.png: Folder not found"]));
  });

  it("is told as well when it is the hourly sweep that finds the bytes gone", async () => {
    await putItem(item("a", { state: "captured", createdAt: Date.now() - 11 * MIN }));
    wake(); await quiet();
    expect(notices).toEqual([]);
    await alarm("sweep");
    await until(() => expect(notices.map((n) => n.message)).toEqual(["a.png: Capture is gone"]));
  });

  it("is only in the popup where the browser has no notifications", async () => {
    browserIs("safari");
    vi.stubGlobal("fetch", vi.fn(async () => refused()));
    await wait("a");
    wake();
    await until(async () => expect((await getItem("a"))?.state).toBe("failed"));
    await quiet();
    const state = await say<PopupState>({ type: "get-state" });
    expect(state.recent).toEqual([expect.objectContaining({ id: "a", state: "failed", message: "File is larger than your plan allows" })]);
    expect(notices).toEqual([]);
  });
});

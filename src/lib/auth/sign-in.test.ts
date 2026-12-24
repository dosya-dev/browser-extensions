// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { buildConsentUrl, startSignIn, completeSignIn, signOut } from "./sign-in";
import { createRefresher } from "./refresh";
import { createClient } from "../api/client";
import { loadTokens, saveTokens } from "../store/auth-store";
import { withStore } from "../store/db";
import { getPendingPkce, getDestination, getRecentFolders, rememberFolder, setDestination, setPendingPkce } from "../store/prefs";
import { listItems, putItem, putBlob, getBlob } from "../store/items";
import type { SaveItem } from "../messages";

afterEach(() => vi.unstubAllGlobals());

/** A computer in daily use: signed in as "u", a capture that waits, a chosen folder, the caches. */
async function fill(o: { tokens: boolean } = { tokens: true }) {
  const now = Date.now();
  if (o.tokens) await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
  await setDestination({ workspaceId: "w", workspaceName: "W", folderId: null, folderName: "W" });
  await rememberFolder({ workspaceId: "w", workspaceName: "W", folderId: "f", folderName: "F" });
  await putItem({ id: "i1", filename: "a.png", state: "queued", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "w", folderId: null, sha256: "", bytes: 1, createdAt: now, updatedAt: now, fileId: null, message: null, attempts: 0, nextAttemptAt: now });
  await putBlob("i1", new Blob(["x"]));
  await fakeBrowser.storage.local.set({ "folders:w": { folders: [], cachedAt: now }, blockedOrigins: ["https://cdn.x.com/*"], keepMe: 1 });
}
const left = async () => ({
  user: (await loadTokens())?.user.id ?? null, items: (await listItems()).map((i) => [i.id, i.state]), bytes: !!(await getBlob("i1")),
  destination: (await getDestination())?.workspaceId ?? null, recent: (await getRecentFolders()).length,
  caches: Object.keys(await fakeBrowser.storage.local.get(null)).sort(),
});
const nothing = { user: null, items: [], bytes: false, destination: null, recent: 0, caches: ["keepMe"] };

describe("sign-in", () => {
  it("builds the consent url with the four fields", () => {
    const u = new URL(buildConsentUrl({ client: "chrome", challenge: "C".repeat(43), state: "s".repeat(32), redirectUri: "https://abc.chromiumapp.org/callback" }));
    expect(u.origin + u.pathname).toBe("https://app.dosya.dev/connect/extension");
    expect(Object.fromEntries(u.searchParams)).toEqual({ client: "chrome", code_challenge: "C".repeat(43), state: "s".repeat(32), redirect_uri: "https://abc.chromiumapp.org/callback" });
  });
  it("startSignIn stores the pending pkce, launches, and completes with the code from the callback", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ ok: true, access_token: "a", refresh_token: "r", user: { id: "u", email: "e", name: "n" } }), { status: 200 })); vi.stubGlobal("fetch", f);
    let launched = "";
    const launch = async (url: string) => { launched = url; const state = new URL(url).searchParams.get("state")!; return `https://abc.chromiumapp.org/callback?code=dmoc_1&state=${state}`; };
    const r = await startSignIn({ client: "chrome", launch, redirectUri: "https://abc.chromiumapp.org/callback" });
    expect(r).toEqual({ ok: true });
    expect(launched).toContain("/connect/extension?client=chrome");
    expect((await loadTokens())?.accessToken).toBe("a");
    expect(await getPendingPkce()).toBeNull();
    const body = JSON.parse((f.mock.calls[0][1] as RequestInit).body as string);
    expect(body.code).toBe("dmoc_1"); expect(body.client).toBe("chrome"); expect(body.code_verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
  });
  it("a callback whose state does not match is refused and leaves no tokens", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const launch = async () => "https://abc.chromiumapp.org/callback?code=dmoc_1&state=wrong";
    const r = await startSignIn({ client: "firefox", launch, redirectUri: "https://abc.chromiumapp.org/callback" });
    expect(r.ok).toBe(false);
    expect(await loadTokens()).toBeNull();
  });
  it("a cancelled launch is reported, not thrown", async () => {
    const r = await startSignIn({ client: "chrome", launch: async () => null, redirectUri: "x" });
    expect(r).toEqual({ ok: false, error: "Sign-in was cancelled" });
  });
  it("signOut leaves nothing of the previous account behind", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    const now = Date.now();
    const item: SaveItem = { id: "i1", filename: "a.png", state: "done", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "w", folderId: null, sha256: "", bytes: 1, createdAt: now, updatedAt: now, fileId: "f", message: null, attempts: 0, nextAttemptAt: now };
    await saveTokens({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    await setDestination({ workspaceId: "w", workspaceName: "W", folderId: null, folderName: "W" });
    await setPendingPkce({ verifier: "v".repeat(64), state: "S".repeat(32), client: "chrome", startedAt: now });
    await putItem(item); await putBlob("i1", new Blob(["x"]));
    await fakeBrowser.storage.local.set({ "folders:w": { folders: [], cachedAt: now }, blockedOrigins: ["https://cdn.x.com/*"], keepMe: 1 });

    const client = { fetch: vi.fn(async () => new Response("{}", { status: 200 })), json: vi.fn() };
    await signOut(client as unknown as Parameters<typeof signOut>[0]);

    expect(await loadTokens()).toBeNull();
    expect(await getDestination()).toBeNull();
    expect(await listItems()).toEqual([]);
    expect(await getBlob("i1")).toBeNull();
    expect(await getPendingPkce()).toBeNull();
    const local = await fakeBrowser.storage.local.get(null);
    expect(Object.keys(local).filter((k) => k.startsWith("folders:"))).toEqual([]);
    expect(local.blockedOrigins).toBeUndefined();
    expect(local.keepMe).toBe(1);
  });
  it("signOut clears this computer first and does not wait for a server that never answers", async () => {
    await fill();
    const asked = vi.fn((..._: [string, RequestInit]) => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", asked);
    const client = createClient({ get: async () => (await loadTokens())?.accessToken ?? null, refresh: async () => null }, "https://api.test");
    expect(await Promise.race([signOut(client).then(() => "done"), new Promise((r) => setTimeout(r, 300))])).toBe("done");
    expect(await left()).toEqual(nothing);
    // The refresh token is all the server needs to end the session.
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(asked.mock.calls[0]![0]).toBe("https://api.test/api/auth/mobile/logout");
    expect(JSON.parse(asked.mock.calls[0]![1].body as string)).toEqual({ refresh_token: "r" });
  });
  it("signOut goes through even when the browser's small storage does not answer", async () => {
    await fill();
    const local = vi.spyOn(fakeBrowser.storage.local, "get").mockRejectedValue(new Error("Internal error"));
    const session = vi.spyOn(fakeBrowser.storage.session, "remove").mockRejectedValue(new Error("Internal error"));
    await signOut({ fetch: vi.fn(async () => new Response("{}")), json: vi.fn() } as unknown as Parameters<typeof signOut>[0]);
    local.mockRestore(); session.mockRestore();
    expect(await loadTokens()).toBeNull(); expect(await listItems()).toEqual([]);
  });

  describe("signing in after a session that ended by itself", () => {
    /** The server refuses to renew the tokens, which ends the session of the person before. */
    const end = async () => { vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 }))); await createRefresher("https://api.test").refresh(); expect(await loadTokens()).toBeNull(); };
    const signInAs = async (id: string) => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, access_token: "b", refresh_token: "s", user: { id, email: "e", name: "n" } }), { status: 200 })));
      await setPendingPkce({ verifier: "v".repeat(64), state: "S".repeat(32), client: "edge", startedAt: Date.now() });
      expect(await completeSignIn({ code: "dmoc_3", state: "S".repeat(32) })).toEqual({ ok: true });
      expect((await loadTokens())?.user.id).toBe(id);
    };
    it("the same person finds the captures that still wait, and the settings", async () => {
      await fill(); const before = await left();
      await end(); await signInAs("u");
      expect(await left()).toEqual({ ...before, user: "u" });
      expect(await (await getBlob("i1"))?.text()).toBe("x");
    });
    it("another person starts empty", async () => {
      await fill(); await end(); await signInAs("v");
      expect(await left()).toEqual({ ...nothing, user: "v" });
    });
    it("another person starts empty also while the first is still signed in", async () => {
      await fill(); await signInAs("v");
      expect(await left()).toEqual({ ...nothing, user: "v" });
    });
    it("nothing is cleared when nobody knows who was here before", async () => {
      await fill(); const before = await left();
      await withStore("auth", "readwrite", (s) => { s.clear(); }); // what an older version left
      await signInAs("v");
      expect(await left()).toEqual({ ...before, user: "v" });
    });
    it("what was still being written during a sign-out is gone as well", async () => {
      await fill();
      await signOut({ fetch: vi.fn(async () => new Response("{}")), json: vi.fn() } as unknown as Parameters<typeof signOut>[0]);
      await fill({ tokens: false }); // a capture and a folder list that were under way
      await signInAs("u");
      expect(await left()).toEqual({ ...nothing, user: "u" });
    });
  });
  it("completeSignIn works for the done-page fallback", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, access_token: "a2", refresh_token: "r2", user: { id: "u", email: "e", name: "n" } }), { status: 200 })));
    await fakeBrowser.storage.session.set({ pendingPkce: { verifier: "v".repeat(64), state: "S".repeat(32), client: "edge" } });
    expect(await completeSignIn({ code: "dmoc_2", state: "S".repeat(32) })).toEqual({ ok: true });
    expect((await loadTokens())?.accessToken).toBe("a2");
  });
});

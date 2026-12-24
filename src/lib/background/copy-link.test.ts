// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createClient } from "../api/client";
import { LINK_UNCONFIRMED } from "../api/routes";
import { createRefresher } from "../auth/refresh";
import { loadTokens, replaceTokens, saveTokens } from "../store/auth-store";
import { putItem } from "../store/items";
import { setPendingPkce } from "../store/prefs";
import type { SaveItem } from "../messages";
import { createHandlers } from "./handlers";

const API = "https://api.test";
const MINUTE = 60_000;
const ada = { accessToken: "ada", refreshToken: "ada-r", user: { id: "ada", email: "a", name: "Ada" } };
const item = (id: string): SaveItem => ({ id, filename: "f", state: "done", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: `file_${id}`, message: null, attempts: 0, nextAttemptAt: 0 });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

interface Link { id: string; url: string; file: string; by: string | null; expires: number | null; password?: boolean }
/** Every link that was made, and the ones among them that still open. */
let made: Link[] = [];
let live: Link[] = [];
let asked: Array<{ method: string; headers: Record<string, string> }> = [];
/** Answers in place of the server, after a POST has stored its link. */
let instead: (method: string) => Promise<Response | void> | Response | void = () => {};
let now = 1_000_000;

/** A link as the API writes it. */
const listed = (l: Link) => ({ id: l.id, url: l.url, expires_at: l.expires, is_password_protected: l.password ? 1 : 0 });

function serve() {
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = new URL(input).pathname;
    if (path === "/api/auth/extension/exchange") return json({ access_token: "bob", refresh_token: "bob-r", user: { id: "bob", email: "b", name: "Bob" } });
    if (path === "/api/auth/mobile/logout") return json({ ok: true });
    if (path === "/api/auth/mobile/refresh") return json({ ok: false }, 401);
    const method = init.method ?? "GET";
    const headers = init.headers as Record<string, string>;
    const file = path.split("/")[3]!;
    asked.push({ method, headers });
    if (method === "POST") {
      const n = made.length + 1;
      const link = { id: `link_${n}`, url: `https://dosya.dev/s/link${n}`, file, by: headers.Authorization ?? null, expires: JSON.parse(String(init.body)).expires_at ?? null };
      made.push(link); live.push(link);
      const other = await instead(method); if (other) return other;
      return json({ ok: true, link: listed(link) }, 201, { "X-D1-Bookmark": `mark-${n}` });
    }
    const other = await instead(method); if (other) return other;
    return json({ ok: true, links: live.filter((l) => l.file === file).map(listed) });
  }));
}
function background(createWith = createHandlers) {
  const refresher = createRefresher(API);
  const client = createClient({ get: async () => (await loadTokens())?.accessToken ?? null, refresh: () => refresher.refresh() }, API, { sleep: async () => {} });
  return createWith({ client, refresher, runner: { tick: async () => {} }, now: () => now } as unknown as Parameters<typeof createHandlers>[0]);
}
const copy = (h: ReturnType<typeof background>, expiresDays: 7 | 30 | null = 7, itemId = "1", again?: true) =>
  h.handle({ type: "copy-link", itemId, expiresDays, ...(again && { again }) }).then((r) => (r as { url?: string }).url ?? "none", (e) => String(e));
const session = async () => JSON.stringify(await fakeBrowser.storage.session.get(null));

beforeEach(async () => {
  made = []; live = []; asked = []; instead = () => {}; now = 1_000_000;
  serve();
  await saveTokens(ada);
  await putItem(item("1")); await putItem(item("2"));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("copy-link", () => {
  it("answers from the link that was made for ten minutes, and then makes a new one", async () => {
    const h = background();
    expect(await copy(h)).toBe("https://dosya.dev/s/link1");
    expect(await copy(h, 30)).toBe("https://dosya.dev/s/link2");
    now += 10 * MINUTE - 1;
    expect(await copy(h)).toBe("https://dosya.dev/s/link1");
    now += 1;
    expect(await copy(h)).toBe("https://dosya.dev/s/link3");
    // The other one is not needed any more either.
    expect((await session()).match(/link\d/g)).toEqual(["link3"]);
  });

  it("two clicks at the same moment make one link", async () => {
    const h = background();
    expect(await Promise.all([copy(h), copy(h), copy(h)])).toEqual(Array(3).fill("https://dosya.dev/s/link1"));
    expect(made).toHaveLength(1);
  });

  it("every file and every expiry has a link of its own", async () => {
    const h = background();
    const all = [await copy(h, 7), await copy(h, 30), await copy(h, null), await copy(h, 7, "2")];
    expect(new Set(all).size).toBe(4);
    expect(made.map((l) => [l.file, l.expires])).toEqual([["file_1", 1_000 + 7 * 86400], ["file_1", 1_000 + 30 * 86400], ["file_1", null], ["file_2", 1_000 + 7 * 86400]]);
    expect([await copy(h, 7), await copy(h, 30), await copy(h, null), await copy(h, 7, "2")]).toEqual(all);
    expect(made).toHaveLength(4);
  });

  it("makes a new link when the one it knows was revoked, and goes on with that one", async () => {
    const h = background();
    await copy(h); await copy(h, 30);
    live = live.filter((l) => l.id !== "link_1"); // the other link of this file still opens
    expect(await copy(h)).toBe("https://dosya.dev/s/link3");
    expect(await copy(h)).toBe("https://dosya.dev/s/link3");
    expect(await copy(h, 30)).toBe("https://dosya.dev/s/link2");
    expect(made).toHaveLength(3);
  });

  it.each<[string, Partial<Link>]>([
    ["expires at another time", { expires: 5_000_000 }],
    ["never expires", { expires: null }],
    ["has expired", { expires: 1 }],
    ["asks for a password", { password: true }],
  ])("makes a new link when the one it knows %s by now", async (_how, change) => {
    const h = background();
    await copy(h);
    Object.assign(made[0]!, change);
    expect(await copy(h)).toBe("https://dosya.dev/s/link2");
    expect(await copy(h)).toBe("https://dosya.dev/s/link2");
    expect(made).toHaveLength(2);
  });

  it("goes on with a link that expires sooner than asked for, because the workspace allows no longer one", async () => {
    const h = background();
    instead = (method) => { if (method === "POST") made.at(-1)!.expires = 9_000; };
    await copy(h, null);
    expect(await copy(h, null)).toBe("https://dosya.dev/s/link1");
    expect(made).toHaveLength(1);
  });

  it("asks with the bookmark of the answer, so that a copy of the database that lags does not deny the link", async () => {
    const h = background();
    await copy(h);
    await copy(h);
    expect(asked.map((r) => r.method)).toEqual(["POST", "GET"]);
    expect(asked[1]!.headers).toMatchObject({ "X-D1-Bookmark": "mark-1" });
  });

  it.each([
    ["nobody answers", () => { throw new TypeError("net"); }],
    ["the server has an error", () => json({ ok: false }, 500)],
    ["the role may not list links", () => json({ ok: false }, 403)],
    ["there are too many requests", () => json({ ok: false }, 429)],
    ["the answer is no list", () => json({ ok: true })],
  ])("copies the link it knows when the question for it stays open because %s", async (_why, answer) => {
    const h = background();
    await copy(h);
    instead = (method) => { if (method === "GET") return answer(); };
    expect(await copy(h)).toBe("https://dosya.dev/s/link1");
    expect(made).toHaveLength(1);
  });

  it("does not copy the link of a file that is gone", async () => {
    const h = background();
    await copy(h);
    instead = () => json({ ok: false, error: "File not found" }, 404);
    expect(await copy(h)).toContain("404");
    expect(await session()).not.toContain("link1");
  });

  it("does not remember a refusal", async () => {
    const h = background();
    instead = () => json({ ok: false }, 403);
    expect(await copy(h)).toContain("403");
    instead = () => {};
    expect(await copy(h)).toBe("https://dosya.dev/s/link2");
  });

  it("knows after a restart that a link was on its way, says so once and makes another when asked again", async () => {
    let started!: () => void; const stored = new Promise<void>((r) => { started = r; });
    let end!: () => void; const gone = new Promise<void>((_, reject) => { end = () => reject(new TypeError("net")); });
    instead = () => { started(); return gone; };
    const before = copy(background());
    await stored;
    // The browser stops the background, and with it everything that waits, and starts it again.
    vi.resetModules();
    const restarted = background((await import("./handlers")).createHandlers);
    instead = () => {};
    expect(await copy(restarted)).toContain(LINK_UNCONFIRMED);
    expect(made).toHaveLength(1);
    expect(await copy(restarted, 7, "1", true)).toBe("https://dosya.dev/s/link2");
    expect(await copy(restarted)).toBe("https://dosya.dev/s/link2");
    end(); await before;
  });
});

/** Whoever has a link can open the file, so it goes when the sign-in goes. */
describe("the links of the last minutes", () => {
  it("are kept for the session only, never on disk", async () => {
    await copy(background());
    expect(await session()).toContain("https://dosya.dev/s/link1");
    expect(JSON.stringify(await fakeBrowser.storage.local.get(null))).not.toContain("link1");
  });

  it("are gone after signing out", async () => {
    const h = background();
    await copy(h); await copy(h, 30);
    await h.handle({ type: "sign-out" });
    expect(await session()).not.toContain("dosya.dev/s/");
    await saveTokens(ada); await putItem(item("1"));
    expect(await copy(h)).toBe("https://dosya.dev/s/link3");
  });

  it("do not come back with an answer that arrives after signing out", async () => {
    const h = background();
    let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
    let started!: () => void; const stored = new Promise<void>((r) => { started = r; });
    instead = (method) => { if (method === "POST") { started(); return gate; } };
    const late = copy(h);
    await stored;
    await h.handle({ type: "sign-out" });
    go(); await late;
    expect(await session()).toBe("{}");
  });

  it("do not wait for the request of the person before", async () => {
    const h = background();
    let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
    let started!: () => void; const stored = new Promise<void>((r) => { started = r; });
    instead = (method) => { if (method === "POST" && made.length === 1) { started(); return gate; } };
    const hers = copy(h);
    await stored;
    await replaceTokens(ada, null); // the session ended, which leaves the list of saves in place
    await saveTokens({ ...ada, accessToken: "bob" });
    expect(await copy(h)).toBe("https://dosya.dev/s/link2");
    go(); await hers;
    expect(await copy(h)).toBe("https://dosya.dev/s/link2");
    expect(made.map((l) => l.by)).toEqual(["Bearer ada", "Bearer bob"]);
  });

  it("are joined by a second click also when the request of the person before ends meanwhile", async () => {
    const h = background();
    const gates = [0, 1].map(() => { let go!: () => void; const open = new Promise<void>((r) => { go = r; }); return { go, open }; });
    instead = (method) => { if (method === "POST") return gates[made.length - 1]!.open; };
    const hers = copy(h);
    await vi.waitFor(() => expect(made).toHaveLength(1));
    await replaceTokens(ada, null);
    await saveTokens({ ...ada, accessToken: "bob" });
    const his = copy(h);
    await vi.waitFor(() => expect(made).toHaveLength(2));
    gates[0]!.go(); await hers;
    const second = copy(h);
    await new Promise((r) => setTimeout(r, 30)); // it has looked for the link by now
    gates[1]!.go();
    expect(await Promise.all([his, second])).toEqual(Array(2).fill("https://dosya.dev/s/link2"));
    expect(made).toHaveLength(2);
  });

  it("are not for the next person who signs in", async () => {
    const h = background();
    await copy(h);
    await setPendingPkce({ verifier: "v", state: "s", client: "chrome", startedAt: Date.now() });
    expect(await h.handle({ type: "extension-callback", code: "c", state: "s" })).toEqual({ ok: true });
    expect(await session()).not.toContain("dosya.dev/s/");
    expect(await copy(h)).toBe("none"); // nor are the saves
    await putItem(item("1"));
    await copy(h);
    expect(made.map((l) => l.by)).toEqual(["Bearer ada", "Bearer bob"]);
  });

  it("are not handed out when the question shows that the sign-in is over", async () => {
    const h = background();
    await copy(h);
    instead = () => json({ ok: false }, 401);
    expect(await copy(h)).toContain("401");
    expect(await loadTokens()).toBeNull();
    expect(await session()).toBe("{}");
  });
});

// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { createClient, ApiError } from "./client";
const res = (status: number, body = "{}", headers: Record<string, string> = {}) => new Response(body, { status, headers });
function provider(tokens: (string | null)[]) { let i = 0; return { get: async () => tokens[Math.min(i, tokens.length - 1)], refresh: vi.fn(async () => tokens[++i] ?? null) }; }

afterEach(() => { vi.unstubAllGlobals(); });

describe("api client", () => {
  it("sends the bearer and returns json", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => res(200, '{"ok":true}')); vi.stubGlobal("fetch", f);
    const c = createClient(provider(["t1"]), "https://api.test", { sleep: async () => {} });
    expect(await c.json("/api/workspaces")).toEqual({ ok: true });
    expect((f.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer t1" });
  });
  it("refreshes once on 401 and retries with the new token", async () => {
    const f = vi.fn().mockResolvedValueOnce(res(401)).mockResolvedValueOnce(res(200, '{"ok":1}')); vi.stubGlobal("fetch", f);
    const p = provider(["old", "new"]);
    const c = createClient(p, "https://api.test", { sleep: async () => {} });
    expect(await c.json("/api/x")).toEqual({ ok: 1 });
    expect(p.refresh).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[1][1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer new" });
  });
  it("a second 401 is an ApiError, not a loop", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => res(401)));
    const c = createClient(provider(["a", "b"]), "https://api.test", { sleep: async () => {} });
    await expect(c.json("/api/x")).rejects.toMatchObject({ status: 401 });
  });
  it("retries 503 and network errors three times with growing waits, then throws", async () => {
    const waits: number[] = [];
    const f = vi.fn().mockRejectedValueOnce(new TypeError("net")).mockResolvedValueOnce(res(503)).mockResolvedValueOnce(res(200, "{}")); vi.stubGlobal("fetch", f);
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async (ms) => { waits.push(ms); } });
    await c.json("/api/x");
    expect(waits).toEqual([1000, 2000]);
    vi.stubGlobal("fetch", vi.fn(async () => res(503)));
    await expect(c.json("/api/x")).rejects.toBeInstanceOf(ApiError);
  });
  it("a POST is sent once when no answer comes back: the server may have done it", async () => {
    const waits: number[] = [];
    const f = vi.fn(async () => { throw new TypeError("net"); }); vi.stubGlobal("fetch", f);
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async (ms) => { waits.push(ms); } });
    await expect(c.json("/api/x", { method: "POST", body: "{}" })).rejects.toMatchObject({ status: 0 });
    await expect(c.fetch("/api/x", { method: "post" })).rejects.toMatchObject({ status: 0 });
    expect(f).toHaveBeenCalledTimes(2); // two calls of ours, one request each
    expect(waits).toEqual([]);
  });
  it("a POST answered 503 is sent once: the 503 can come after the work was done", async () => {
    const f = vi.fn(async () => res(503)); vi.stubGlobal("fetch", f);
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async () => {} });
    await expect(c.json("/api/x", { method: "POST", body: "{}" })).rejects.toMatchObject({ status: 503 });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it.each(["GET", "HEAD", "PUT", "put"])("%s is still sent again after a network error and a 503", async (method) => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("net")).mockResolvedValueOnce(res(503)).mockResolvedValueOnce(res(200)); vi.stubGlobal("fetch", f);
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async () => {} });
    expect((await c.fetch("/api/x", { method })).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(3);
  });
  it("a POST refused with 401 is sent again with the new token, and not once more when that answer is lost", async () => {
    const f = vi.fn().mockResolvedValueOnce(res(401)).mockResolvedValueOnce(res(200, '{"ok":1}')); vi.stubGlobal("fetch", f);
    expect(await createClient(provider(["old", "new"]), "https://api.test", { sleep: async () => {} }).json("/api/x", { method: "POST" })).toEqual({ ok: 1 });
    expect((f.mock.calls[1][1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer new" });
    const g = vi.fn().mockResolvedValueOnce(res(401)).mockRejectedValue(new TypeError("net")); vi.stubGlobal("fetch", g);
    await expect(createClient(provider(["old", "new"]), "https://api.test", { sleep: async () => {} }).json("/api/x", { method: "POST" })).rejects.toMatchObject({ status: 0 });
    expect(g).toHaveBeenCalledTimes(2);
  });
  it("a POST the caller marks as safe to repeat is repeated, and the mark stays out of the request", async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("net")).mockResolvedValueOnce(res(503)).mockResolvedValueOnce(res(200, '{"ok":1}')); vi.stubGlobal("fetch", f);
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async () => {} });
    expect(await c.json("/api/x", { method: "POST", replay: true })).toEqual({ ok: 1 });
    expect(f).toHaveBeenCalledTimes(3);
    expect(f.mock.calls[0][1]).not.toHaveProperty("replay");
  });
  it("an answer that cannot be read counts as no answer", async () => {
    const f = vi.fn(async () => res(201, '{"ok":true,"li')); vi.stubGlobal("fetch", f);
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async () => {} });
    await expect(c.json("/api/x", { method: "POST" })).rejects.toMatchObject({ status: 0 });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("an error answer whose body breaks off keeps its status", async () => {
    const broken = () => new Response(new ReadableStream({ pull(c) { c.error(new TypeError("terminated")); } }), { status: 500 });
    vi.stubGlobal("fetch", vi.fn(async () => broken()));
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async () => {} });
    await expect(c.json("/api/x", { method: "POST" })).rejects.toMatchObject({ status: 500, outcomeUnknown: true });
  });
  it("sends the newest bookmark it has seen, so that a read right after a write knows of it", async () => {
    const mark = (n: number) => `0000000${n}-00000000-00000000-0000000000000000`;
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => res(200)); vi.stubGlobal("fetch", f);
    for (const n of [1, 3, 2]) f.mockResolvedValueOnce(res(n === 3 ? 201 : 200, "{}", { "X-D1-Bookmark": mark(n) }));
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async () => {} });
    await c.json("/api/x"); await c.json("/api/x", { method: "POST" }); await c.json("/api/x"); await c.json("/api/x");
    const sent = f.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["X-D1-Bookmark"]);
    // The third answer is older than the second one.
    expect(sent).toEqual([undefined, mark(1), mark(3), mark(3)]);
  });
  it("429 carries Retry-After", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => res(429, "{}", { "Retry-After": "17" })));
    const c = createClient(provider(["t"]), "https://api.test", { sleep: async () => {} });
    await expect(c.json("/api/x")).rejects.toMatchObject({ status: 429, retryAfterS: 17 });
  });
});

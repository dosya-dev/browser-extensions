// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { createClient } from "./client";
import { listWorkspaces, listFolders, createFolder, uploadOneShot, createShareLink, isShareLinkLive, exchangeCode, logout, LINK_UNCONFIRMED } from "./routes";
const c = () => createClient({ get: async () => "t", refresh: async () => "t" }, "https://api.test", { sleep: async () => {} });
const ok = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("routes", () => {
  it("listWorkspaces drops end-to-end encrypted ones", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ ok: true, workspaces: [{ id: "a", name: "A", e2ee_mode: 0 }, { id: "v", name: "Vault", e2ee_mode: 1 }] })));
    expect(await listWorkspaces(c())).toEqual([{ id: "a", name: "A" }]);
  });
  it("listFolders maps parent_id to parentId", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ ok: true, folders: [{ id: "f", name: "F", parent_id: null }] })));
    expect(await listFolders(c(), "ws")).toEqual([{ id: "f", name: "F", parentId: null }]);
  });
  it("uploadOneShot sends the blob with both headers and reads the file id; a replay is flagged", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => ok({ ok: true, file: { id: "file_1" } }, 200, { "X-Dosya-Idempotent-Replay": "true" })); vi.stubGlobal("fetch", f);
    const r = await uploadOneShot(c(), { workspaceId: "ws", folderId: "fo", filename: "a b.png", blob: new Blob(["x"]), sha256: "ab".repeat(32), idempotencyKey: "3fa85f64-5717-4562-b3fc-2c963f66afa6" });
    expect(r).toEqual({ fileId: "file_1", replayed: true });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/upload/file?workspace_id=ws&folder_id=fo&file_name=a+b.png");
    expect(init.method).toBe("PUT"); expect(init.body).toBeInstanceOf(Blob);
    expect(init.headers).toMatchObject({ "X-Dosya-Sha256": "ab".repeat(32), "X-Dosya-Idempotency-Key": "3fa85f64-5717-4562-b3fc-2c963f66afa6" });
    expect(init.headers).not.toHaveProperty("Content-Length");
  });
  it("createShareLink posts the shared body builder's output and returns the link", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => ok({ ok: true, link: { id: "link_1", token: "abc", url: "https://dosya.dev/s/abc", expires_at: 1_700_000_000 } }, 201)); vi.stubGlobal("fetch", f);
    expect(await createShareLink(c(), "file_1", 1_700_000_000)).toEqual({ id: "link_1", url: "https://dosya.dev/s/abc", expiresAt: 1_700_000_000 });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/files/file_1/share");
    expect(JSON.parse(init.body as string)).toEqual({ expires_at: 1_700_000_000 });
  });
  it.each([
    ["the connection drops", () => { throw new TypeError("net"); }],
    ["the server answers 503", () => ok({ ok: false }, 503)],
    ["the server answers 500", () => ok({ ok: false }, 500)],
    ["the answer is cut off", () => new Response('{"ok":true,"link":{"url":"https://do', { status: 201 })],
    ["the answer names no link", () => ok({ ok: true }, 201)],
  ])("createShareLink makes one link and says it is unconfirmed when %s", async (_when, answer) => {
    let links = 0;
    vi.stubGlobal("fetch", vi.fn(async () => { links++; return answer(); })); // the link is stored before the answer goes missing
    const err = await createShareLink(c(), "file_1", null).then(() => null, (e: unknown) => e);
    expect(links).toBe(1);
    // The background answers the popup with String(error).
    expect(String(err)).toContain(LINK_UNCONFIRMED);
  });
  it.each([400, 403, 404, 429])("createShareLink passes a %i on as a plain refusal", async (status) => {
    const f = vi.fn(async () => ok({ ok: false, error: "no" }, status)); vi.stubGlobal("fetch", f);
    const err = await createShareLink(c(), "file_1", null).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ status });
    expect(String(err)).not.toContain(LINK_UNCONFIRMED);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("createShareLink is no unconfirmed link when the token could not even be read", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const noToken = createClient({ get: async () => { throw new Error("storage"); }, refresh: async () => null }, "https://api.test", { sleep: async () => {} });
    await expect(createShareLink(noToken, "file_1", null)).rejects.toThrow("storage");
    expect(f).not.toHaveBeenCalled();
  });
  it("isShareLinkLive looks for the link among those of its file that still open", async () => {
    const link = { id: "link_1", url: "https://dosya.dev/s/abc", expiresAt: 1_700_000_000 };
    let row = { id: "link_1", url: link.url, expires_at: 1_700_000_000 as number | null, is_password_protected: 0 };
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => ok({ ok: true, links: [{ ...row, id: "link_2" }, row] })); vi.stubGlobal("fetch", f);
    expect(await isShareLinkLive(c(), "file_1", link)).toBe(true);
    expect(f.mock.calls[0][0]).toBe("https://api.test/api/files/file_1/share");
    expect(f.mock.calls[0][1].method ?? "GET").toBe("GET");
    // Its address may be written in another way by now, for example after the workspace got a handle.
    expect(await isShareLinkLive(c(), "file_1", { ...link, url: "https://dosya.dev/s/@acme/abc" })).toBe(true);
    expect(await isShareLinkLive(c(), "file_1", { ...link, id: "link_3" })).toBe(false);
    const made = row;
    for (const change of [{ expires_at: null }, { expires_at: 1 }, { is_password_protected: 1 }]) {
      row = { ...made, ...change };
      expect(await isShareLinkLive(c(), "file_1", link)).toBe(false);
    }
    // A link without an expiry, as the server lists it.
    row = { ...made, expires_at: null };
    expect(await isShareLinkLive(c(), "file_1", { ...link, expiresAt: null })).toBe(true);
  });
  it("isShareLinkLive is false for a file that is gone, and any other refusal is no answer", async () => {
    const link = { id: "link_1", url: "https://dosya.dev/s/abc", expiresAt: null };
    vi.stubGlobal("fetch", vi.fn(async () => ok({ ok: false }, 404)));
    expect(await isShareLinkLive(c(), "file_1", link)).toBe(false);
    for (const status of [401, 403, 429, 500]) {
      vi.stubGlobal("fetch", vi.fn(async () => ok({ ok: false }, status)));
      await expect(isShareLinkLive(c(), "file_1", link)).rejects.toMatchObject({ status });
    }
  });
  it.each([
    ["createShareLink", 30_000, () => createShareLink(c(), "file_1", null)],
    ["isShareLinkLive", 5_000, () => isShareLinkLive(c(), "file_1", { id: "link_1", url: "https://dosya.dev/s/abc", expiresAt: null })],
  ])("%s does not wait for ever, because later clicks wait with it", async (_name, limit, call) => {
    const f = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => { init.signal?.addEventListener("abort", () => reject(init.signal!.reason)); })); vi.stubGlobal("fetch", f);
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => { const a = new AbortController(); setTimeout(() => a.abort(new DOMException("late", "TimeoutError")), 5); return a.signal; });
    const err = await call().then(() => null, (e: unknown) => e);
    expect(timeout.mock.calls).toEqual([[limit]]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(err)).toContain(limit === 30_000 ? LINK_UNCONFIRMED : "API 0");
  }, 3_000);
  it("createFolder and logout are sent again: the server answers both the same way twice", async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("net")).mockResolvedValueOnce(ok({}, 503)).mockResolvedValueOnce(ok({ ok: true, folder: { id: "fo", name: "New", parent_id: null } }, 201)); vi.stubGlobal("fetch", f);
    expect(await createFolder(c(), "ws", null, "New")).toEqual({ id: "fo", name: "New", parentId: null });
    expect(f).toHaveBeenCalledTimes(3);
    const g = vi.fn().mockRejectedValueOnce(new TypeError("net")).mockResolvedValueOnce(ok({ ok: true })); vi.stubGlobal("fetch", g);
    await logout(c(), "r");
    expect(g).toHaveBeenCalledTimes(2);
  });
  it("exchangeCode posts code, verifier and client without an Authorization header", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => ok({ ok: true, access_token: "a", refresh_token: "r", user: { id: "u", email: "e", name: "n", created_at: 1 } })); vi.stubGlobal("fetch", f);
    expect(await exchangeCode("https://api.test", { code: "dmoc_x", verifier: "v", client: "chrome" })).toEqual({ accessToken: "a", refreshToken: "r", user: { id: "u", email: "e", name: "n" } });
    const init = f.mock.calls[0][1] as RequestInit;
    expect(init.headers).not.toHaveProperty("Authorization");
    expect(JSON.parse(init.body as string)).toEqual({ code: "dmoc_x", code_verifier: "v", client: "chrome" });
  });
});

// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { createRunner, badgeText } from "./runner";
import { putItem, getItem, putBlob, getBlob, listItems, deleteItem } from "../store/items";
import { saveTokens, loadTokens } from "../store/auth-store";
import { createClient } from "../api/client";
import { createRefresher } from "../auth/refresh";
import { runUpload } from "../upload/one-shot";
import type { SaveItem } from "../messages";
const item = (id: string, over: Partial<SaveItem> = {}): SaveItem => ({ id, filename: "f", state: "queued", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "w", folderId: null, sha256: "", bytes: 1, createdAt: Number(id), updatedAt: 0, fileId: null, message: null, attempts: 0, nextAttemptAt: 0, ...over });
describe("runner", () => {
  it("runs two at a time, records done, deletes the blob, keeps the item", async () => {
    for (const id of ["1", "2", "3"]) { await putItem(item(id)); await putBlob(id, new Blob(["x"])); }
    let inFlight = 0, peak = 0;
    const executor = vi.fn(async (i: SaveItem) => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 5)); inFlight--; return { kind: "done" as const, fileId: `f${i.id}` }; });
    const r = createRunner({ executor, now: () => 1000 });
    await r.tick();
    expect(peak).toBe(2); expect(executor).toHaveBeenCalledTimes(2);
    await r.tick();
    expect(executor).toHaveBeenCalledTimes(3);
    expect((await getItem("1"))?.state).toBe("done"); expect(await getBlob("1")).toBeNull(); expect((await getItem("1"))?.fileId).toBe("f1");
  });
  it("a retry result reschedules; a failed result keeps the blob", async () => {
    await putItem(item("1")); await putBlob("1", new Blob(["x"]));
    const r = createRunner({ executor: async () => ({ kind: "retry", afterMs: 3000, message: "Waiting for network" }), now: () => 1000 });
    await r.tick();
    expect((await getItem("1"))).toMatchObject({ state: "queued", attempts: 1, nextAttemptAt: 4000, message: "Waiting for network" });
    const f = createRunner({ executor: async () => ({ kind: "failed", message: "Too big" }), now: () => 5000 });
    await f.tick();
    expect((await getItem("1"))?.state).toBe("failed"); expect(await getBlob("1")).not.toBeNull();
  });
  it("an executor that throws retries with backoff and the message 'Upload interrupted'", async () => {
    await putItem(item("1")); await putBlob("1", new Blob(["x"]));
    const r = createRunner({ executor: async () => { throw new Error("boom"); }, now: () => 1000 });
    await r.tick();
    const updated = await getItem("1");
    expect(updated?.state).toBe("queued");
    expect(updated?.attempts).toBe(1);
    expect(updated?.nextAttemptAt).toBeGreaterThan(1000);
    expect(updated?.message).toBe("Upload interrupted");
  });
  it("stands still while it is not ready, and goes on from there", async () => {
    await putItem(item("1")); await putBlob("1", new Blob(["x"]));
    let ready = false;
    const executor = vi.fn(async () => ({ kind: "done" as const, fileId: "f1" }));
    const r = createRunner({ executor, ready: async () => ready, now: () => 1000 });
    await r.tick();
    expect(executor).not.toHaveBeenCalled(); expect(await getItem("1")).toMatchObject({ state: "queued", attempts: 0, message: null });
    ready = true; await r.tick();
    expect(await getItem("1")).toMatchObject({ state: "done", fileId: "f1" });
  });
  it("does not send a row that went away after the list was read, and does not bring it back", async () => {
    await putItem(item("1")); await putBlob("1", new Blob(["x"]));
    const executor = vi.fn(async () => ({ kind: "done" as const, fileId: "f1" }));
    const tick = createRunner({ executor, now: () => 1000 }).tick();
    await deleteItem("1"); await tick;
    expect(executor).not.toHaveBeenCalled(); expect(await getItem("1")).toBeNull();
  });
  it("waits out a day without network, and a sign-in that has to be renewed when it is over", async () => {
    const minute = 60_000;
    await saveTokens({ accessToken: "old", refreshToken: "r1", user: { id: "u", email: "e", name: "n" } });
    await putItem(item("1")); await putBlob("1", new Blob(["x"]));
    let network: "gone" | "flickers" | "back" = "gone"; let clock = 1000;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const renewal = url.includes("/refresh");
      if (network === "gone" || (network === "flickers" && renewal)) throw new TypeError("Failed to fetch");
      if (renewal) return new Response(JSON.stringify({ access_token: "new", refresh_token: "r2" }));
      const known = (init.headers as Record<string, string>).Authorization === "Bearer new";
      return new Response(JSON.stringify(known ? { file: { id: "file_1" } } : {}), { status: known ? 201 : 401 });
    }));
    try {
      const refresher = createRefresher("https://api");
      const client = createClient({ get: async () => (await loadTokens())?.accessToken ?? null, refresh: () => refresher.refresh() }, "https://api", { sleep: async () => {} });
      const executor = vi.fn((i: SaveItem) => runUpload(i, { client, getBlob }));
      const r = createRunner({ executor, now: () => clock });
      for (const end = clock + 24 * 60 * minute; clock < end; clock += minute) await r.tick();
      expect(await getItem("1")).toMatchObject({ state: "queued", message: "Waiting for network" });
      expect(executor.mock.calls.length, "about every five minutes").toBeLessThan(310);
      network = "flickers"; clock += 10 * minute; await r.tick();
      expect(await getItem("1")).toMatchObject({ state: "queued", message: "Waiting for network" });
      network = "back"; clock += 10 * minute; await r.tick();
      expect(await getItem("1")).toMatchObject({ state: "done", fileId: "file_1" });
      expect((await loadTokens())?.refreshToken).toBe("r2");
    } finally { vi.unstubAllGlobals(); }
  });
  it("recoverOnStartup returns uploading items to queued and the badge counts queued plus waiting", async () => {
    await putItem(item("1", { state: "uploading", updatedAt: -700_000 })); await putItem(item("2", { state: "done" })); await putItem(item("3", { nextAttemptAt: 9999 }));
    const r = createRunner({ executor: async () => ({ kind: "done", fileId: "f" }), now: () => 100 });
    await r.recoverOnStartup();
    expect((await getItem("1"))?.state).toBe("queued");
    expect(badgeText(await listItems())).toBe("2");
    expect(badgeText([item("x", { state: "done" })])).toBe("");
  });
});

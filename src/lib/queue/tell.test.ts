// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { IDBIndex } from "fake-indexeddb";
import { createTeller, QUIET_MS } from "./tell";
import { getItem, listByState, putItem, updateItem } from "../store/items";
import type { SaveItem } from "../messages";
const row = (id: string, over: Partial<SaveItem> = {}): SaveItem => ({ id, filename: `${id}.png`, state: "failed", kind: "image", sourceUrl: "", sourceTitle: "", workspaceId: "w", folderId: null, sha256: "", bytes: 1, createdAt: 1, updatedAt: 1, fileId: null, message: "Folder not found", attempts: 0, nextAttemptAt: 0, toldAt: 0, ...over });
function setup(start = 1_000_000) {
  const clock = { now: start };
  const said: Array<{ id: string; message: string }> = [];
  const notify = vi.fn(async (_title: string, message: string, id: string) => { said.push({ id, message }); });
  return { clock, said, notify, tell: createTeller({ notify, now: () => clock.now }) };
}
const refuse = async (...ids: string[]) => { for (const id of ids) await putItem(row(id)); };

describe("telling about refused saves", () => {
  it("gives each file its own notice, once", async () => {
    const t = setup(); await refuse("a", "b");
    await t.tell(); await t.tell();
    expect(t.said).toEqual([{ id: "not-saved:a", message: "a.png: Folder not found" }, { id: "not-saved:b", message: "b.png: Folder not found" }]);
    expect(t.notify.mock.calls[0]![0]).toBe("Could not save");
  });
  it("turns the fourth in a row into a summary of all of them, then stays quiet for a while", async () => {
    const t = setup(); await refuse("a", "b", "c"); await t.tell();
    await refuse("d"); await t.tell();
    expect(t.said.slice(3)).toEqual([{ id: "not-saved", message: "4 files were not saved. Open Save to dosya to see why." }]);
    await refuse("e", "f"); t.clock.now += QUIET_MS - 1; await t.tell();
    expect(t.said).toHaveLength(4);
    t.clock.now += 1; await t.tell();
    expect(t.said.slice(4).map((s) => s.message)).toEqual(["e.png: Folder not found", "f.png: Folder not found"]);
  });
  it("two calls at the same moment tell once", async () => {
    const t = setup(); await refuse("a");
    await Promise.all([t.tell(), t.tell(), t.tell()]);
    expect(t.said).toHaveLength(1);
  });
  it("a burst of calls while a notice goes up is answered by one more look at the rows, not by one each", async () => {
    const t = setup(); await refuse("a");
    const look = vi.spyOn(IDBIndex.prototype, "getAll");
    try {
      let shown!: () => void;
      t.notify.mockImplementationOnce(() => new Promise<void>((r) => { shown = r; }));
      const first = t.tell(); await vi.waitFor(() => expect(t.notify).toHaveBeenCalled());
      await refuse("b");
      const burst = Array.from({ length: 200 }, () => t.tell());
      shown(); await Promise.all([first, ...burst]);
      expect(t.said.map((s) => s.message)).toEqual(["b.png: Folder not found"]);
      expect(look).toHaveBeenCalledTimes(2);
    } finally { look.mockRestore(); }
  });
  it("a notice that could not be shown comes the next time", async () => {
    const t = setup(); await refuse("a");
    t.notify.mockRejectedValueOnce(new Error("no notification service"));
    await expect(t.tell()).rejects.toThrow();
    expect((await getItem("a"))?.toldAt).toBe(0);
    await t.tell();
    expect(t.said.map((s) => s.message)).toEqual(["a.png: Folder not found"]);
  });
  it("stopped between the notice and the mark, it puts the same notice up again in the same place", async () => {
    const first = setup(); await refuse("a");
    first.notify.mockImplementation((_t, message, id) => { first.said.push({ id, message }); return new Promise(() => {}); });
    void first.tell(); await vi.waitFor(() => expect(first.said).toHaveLength(1));
    const next = setup(); await next.tell();
    expect(next.said).toEqual(first.said);
  });
  it("leaves rows alone that were never marked: those of older versions, and images a site refused", async () => {
    const t = setup(); await putItem(row("old", { toldAt: undefined }));
    await t.tell();
    expect(t.said).toEqual([]);
  });
  it("a row the person tries again while its notice goes up is told anew if it is refused again", async () => {
    const t = setup(); await refuse("a");
    t.notify.mockImplementationOnce(async (_t, message, id) => { t.said.push({ id, message }); await updateItem("a", { state: "queued" }); });
    await t.tell();
    expect((await getItem("a"))?.toldAt).toBe(0);
    await updateItem("a", { state: "failed", toldAt: 0 }); await t.tell();
    expect(t.said).toHaveLength(2);
  });
  it("a clock that was set back does not keep it quiet", async () => {
    const t = setup(1e12); await refuse("a", "b", "c", "d"); await t.tell();
    t.clock.now = 5e11; await refuse("e"); await t.tell();
    expect(t.said.at(-1)).toEqual({ id: "not-saved:e", message: "e.png: Folder not found" });
  });
  it("shortens a long name in the middle, without cutting a character in two", async () => {
    const t = setup(); await putItem(row("a", { filename: `${"\u{1F4F7}".repeat(80)} 2026-10-07 09.05.png` })); await t.tell();
    expect(t.said[0]!.message).toBe(`${"\u{1F4F7}".repeat(35)}…${"\u{1F4F7}".repeat(3)} 2026-10-07 09.05.png: Folder not found`);
  });
  it("explains the short codes of the capture in words and survives a row without a reason", async () => {
    const t = setup(); await putItem(row("a", { message: "too-large" })); await putItem(row("b", { message: null })); await t.tell();
    expect(t.said.map((s) => s.message)).toEqual(["a.png: Larger than 50 MB", "b.png"]);
  });
  it("marks every row of a summary in one go", async () => {
    const t = setup(); await refuse(...Array.from({ length: 200 }, (_, n) => `f${n}`)); await t.tell();
    expect(t.said).toEqual([{ id: "not-saved", message: "200 files were not saved. Open Save to dosya to see why." }]);
    expect((await listByState("failed")).every((i) => i.toldAt === t.clock.now)).toBe(true);
  });
});

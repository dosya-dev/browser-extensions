import type { SaveItem } from "../messages";
import { listItems, changeItem, deleteBlob, requeueUploading } from "../store/items";
import { backoffMs, type UploadResult } from "../upload/one-shot";
import { applyResult, pickRunnable } from "./machine";
export function badgeText(items: SaveItem[]): string { const n = items.filter((i) => i.state === "queued" || i.state === "uploading").length; return n ? String(n) : ""; }
/** Without `ready` the queue always runs. */
export function createRunner(deps: { executor(item: SaveItem): Promise<UploadResult>; ready?: () => Promise<boolean>; now?: () => number; onChange?: () => void }) {
  const now = deps.now ?? (() => Date.now());
  const running = new Set<string>();
  async function runOne(item: SaveItem): Promise<void> {
    // no await may sit between pickRunnable and this line
    running.add(item.id);
    try {
      // The list it was picked from can be out of date: the row may be gone or saved by now.
      if (!(await changeItem(item.id, (cur) => (cur.state === "queued" ? { state: "uploading" } : null)))) return;
      let result: UploadResult | undefined;
      try { result = await deps.executor(item); }
      catch { result = undefined; }
      // The offscreen document reports its result twice (reply and message); whichever path
      // applied it first moved the row off "uploading", so the other one must not apply again.
      const settled = await changeItem(item.id, (cur) => cur.state !== "uploading" ? null
        : applyResult(cur, result ?? { kind: "retry", afterMs: backoffMs(cur.attempts), message: "Upload interrupted" }, now()));
      if (settled?.state === "done") await deleteBlob(item.id).catch(() => undefined); // the hourly sweep tries again
    } finally { running.delete(item.id); deps.onChange?.(); }
  }
  return {
    running,
    async tick(): Promise<void> {
      if (deps.ready && !(await deps.ready())) return;
      const due = pickRunnable(await listItems(), now(), running);
      await Promise.all(due.map(runOne));
    },
    async recoverOnStartup(): Promise<number> { const n = await requeueUploading(now()); deps.onChange?.(); return n; },
  };
}
